import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendRuntimePtyInputVerified } from '../hosted-terminals/input/runtime-terminal-verified-input'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  clearOwnershipReleaseHoldForPty,
  clearPendingOwnershipHeldInputAcks,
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

  it('preserves inputKind per segment and settles real replay acceptance on aborted transfer', async () => {
    beginOwnershipReleaseHold('t-abort', ['pty-1'])

    writePtyOrHoldDuringRelease('pty-1', 'l', 'driving')
    writePtyOrHoldDuringRelease('pty-1', 's', 'driving')
    writePtyOrHoldDuringRelease('pty-1', '\x1b[1;1R', 'query-reply')
    const accepted = writeAcceptedPtyOrHoldDuringRelease('pty-1', 'prompt\r', 'launch')

    const replayed: { ptyId: string; data: string; inputKind: string; hasAck: boolean }[] = []
    abortOwnershipReleaseHold('t-abort', (ptyId, segment) => {
      replayed.push({
        ptyId,
        data: segment.data,
        inputKind: segment.inputKind,
        hasAck: segment.ackId !== undefined
      })
      return segment.ackId !== undefined ? Promise.resolve(false) : undefined
    })

    // Adjacent same-kind ordinary typing coalesces; distinct kinds and accepted writes stay ordered & typed.
    expect(replayed).toEqual([
      { ptyId: 'pty-1', data: 'ls', inputKind: 'driving', hasAck: false },
      { ptyId: 'pty-1', data: '\x1b[1;1R', inputKind: 'query-reply', hasAck: false },
      { ptyId: 'pty-1', data: 'prompt\r', inputKind: 'launch', hasAck: true }
    ])
    await expect(accepted).resolves.toBe(false)
  })

  it('settles sendRuntimePtyInputVerified with the real held delivery result and preserves inputKind', async () => {
    beginOwnershipReleaseHold('t-verified', ['pty-2'])

    let resolved: boolean | null = null
    const promptSend = sendRuntimePtyInputVerified('pty-2', 'run tests\r', 'launch').then(
      (accepted) => {
        resolved = accepted
        return accepted
      }
    )

    await Promise.resolve()
    expect(resolved).toBeNull()

    const held = takeOwnershipHeldInput('t-verified')
    expect(held['pty-2']).toHaveLength(1)
    expect(held['pty-2']?.[0]).toMatchObject({
      data: 'run tests\r',
      inputKind: 'launch'
    })

    settleOwnershipHeldInputAck(held['pty-2']![0]!.ackId!, false)
    await expect(promptSend).resolves.toBe(false)
  })
})
