import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { sendAgentDraftPasteContent } from '../../lib/agent-session/messaging/paste/agent-draft-paste-content'
import { sendRuntimePtyInputVerified } from '../hosted-terminals/input/runtime-terminal-verified-input'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  clearOwnershipReleaseHoldForPty,
  clearPendingOwnershipHeldInputAcks,
  clearPtyDetachedFromWindow,
  markPtyDetachedFromWindow,
  setOwnershipReleasePostReplyDrain,
  settleOwnershipHeldInputAck,
  takeOwnershipHeldInput,
  writeAcceptedPtyOrHoldDuringRelease,
  writePtyOrHoldDuringRelease
} from './pty-ownership-release-hold'

describe('pty-ownership-release-hold', () => {
  afterEach(() => {
    setOwnershipReleasePostReplyDrain(null)
    clearOwnershipReleaseHoldForPty('pty-1')
    clearOwnershipReleaseHoldForPty('pty-2')
    clearPtyDetachedFromWindow('pty-1')
    clearPtyDetachedFromWindow('pty-2')
    clearPendingOwnershipHeldInputAcks()
    vi.unstubAllGlobals()
  })

  it('does not resolve writeAcceptedPtyOrHoldDuringRelease until real delivery settles', async () => {
    beginOwnershipReleaseHold('t-1', ['pty-1'])

    let settled: boolean | null = null
    const paste = 'x'.repeat(17_000)
    const pending = writeAcceptedPtyOrHoldDuringRelease('pty-1', paste, 'driving').then(
      (accepted) => {
        settled = accepted
        return accepted
      }
    )

    // Still queued: must NOT report accepted=true before delivery.
    await Promise.resolve()
    expect(settled).toBeNull()

    const held = takeOwnershipHeldInput('t-1')
    expect(held['pty-1']).toHaveLength(1)
    expect(held['pty-1']?.[0]).toMatchObject({
      data: paste,
      inputKind: 'driving'
    })
    const ackId = held['pty-1']?.[0]?.ackId
    expect(ackId).toBeTruthy()

    // Even after taking the held payload to send to main, delivery has not happened yet.
    await Promise.resolve()
    expect(settled).toBeNull()

    // Real refusal from main resolves false.
    settleOwnershipHeldInputAck(ackId!, false)
    await expect(pending).resolves.toBe(false)

    // Real acceptance from main resolves true.
    const second = writeAcceptedPtyOrHoldDuringRelease('pty-1', 'ok\r', 'launch')
    const secondHeld = takeOwnershipHeldInput('t-1')
    const secondAck = secondHeld['pty-1']?.[0]?.ackId
    expect(secondHeld['pty-1']?.[0]?.inputKind).toBe('launch')
    settleOwnershipHeldInputAck(secondAck!, true)
    await expect(second).resolves.toBe(true)

    // PTY exit while still buffered settles false without ever reaching main.
    const exited = writeAcceptedPtyOrHoldDuringRelease('pty-1', 'lost', 'driving')
    clearOwnershipReleaseHoldForPty('pty-1')
    await expect(exited).resolves.toBe(false)
  })

  it('keeps a large bracketed agent paste (> 64 KiB) together across detach so no chunks or closing bracket drop', async () => {
    const oldWindowWrites: string[] = []
    vi.stubGlobal('window', {
      api: {
        pty: {
          writeAccepted: vi.fn(async () => false),
          write: vi.fn((_id: string, data: string) => {
            oldWindowWrites.push(data)
          })
        }
      }
    })

    beginOwnershipReleaseHold('t-large-paste', ['pty-1'])
    const payload = 'a'.repeat(65_537)
    const pastePromise = sendAgentDraftPasteContent('pty-1', payload, 'launch')

    // Allow the preflight measurement microtask to enter the chunk write loop.
    await Promise.resolve()
    await Promise.resolve()

    const held = takeOwnershipHeldInput('t-large-paste')
    // Simulate pty:detached clearing the hold on the old window before settlements arrive.
    markPtyDetachedFromWindow('pty-1')
    clearOwnershipReleaseHoldForPty('pty-1', { drainRemaining: true })

    const segments = held['pty-1'] ?? []
    const combined = segments.map((segment) => segment.data).join('')
    expect(combined.startsWith(BRACKETED_PASTE_START)).toBe(true)
    expect(combined.endsWith(BRACKETED_PASTE_END)).toBe(true)
    expect(combined.slice(BRACKETED_PASTE_START.length, -BRACKETED_PASTE_END.length)).toBe(payload)
    expect(segments.every((segment) => segment.inputKind === 'launch')).toBe(true)

    for (const segment of segments) {
      if (segment.ackId) {
        settleOwnershipHeldInputAck(segment.ackId, true)
      }
    }
    await expect(pastePromise).resolves.toBe(true)
    expect(oldWindowWrites).toEqual([])

    // Post-detach writes on the old window must return false instead of falling back to dropped pty:write.
    await expect(sendRuntimePtyInputVerified('pty-1', '\r', 'launch')).resolves.toBe(false)
    expect(oldWindowWrites).toEqual([])
  })

  it('keeps the hold active during async abort replay so fresh input cannot overtake buffered keys', async () => {
    const delivered: string[] = []
    vi.stubGlobal('window', {
      api: {
        pty: {
          write: vi.fn((_id: string, data: string) => {
            delivered.push(data)
          }),
          writeAccepted: vi.fn(async (_id: string, data: string) => {
            delivered.push(data)
            return true
          })
        }
      }
    })

    beginOwnershipReleaseHold('t-order', ['pty-1'])
    const first = writeAcceptedPtyOrHoldDuringRelease('pty-1', '1', 'driving')
    writePtyOrHoldDuringRelease('pty-1', '2', 'driving')

    let resolveFirstReplay!: (accepted: boolean) => void
    abortOwnershipReleaseHold('t-order', (_ptyId, segment) => {
      if (segment.data === '1') {
        return new Promise<boolean>((resolve) => {
          resolveFirstReplay = (accepted) => {
            delivered.push(segment.data)
            resolve(accepted)
          }
        })
      }
      delivered.push(segment.data)
      return true
    })

    // Fresh input arrives while async replay of '1' is still in flight.
    writePtyOrHoldDuringRelease('pty-1', '3', 'driving')
    expect(delivered).toEqual([])

    resolveFirstReplay(true)
    await expect(first).resolves.toBe(true)
    await Promise.resolve()
    await Promise.resolve()

    expect(delivered.join('')).toBe('123')
    // Once replay drains, the hold is released and new input goes directly to window.api.pty.write.
    writePtyOrHoldDuringRelease('pty-1', '4', 'driving')
    expect(delivered.join('')).toBe('1234')
  })
})
