import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { RuntimeTerminalWaiterRegistry } from '../../terminal/wait/terminal-waiter-registry'
import { pasteStartupDraftInCustody, type StartupDraftCustodyHost } from './startup-draft-custody'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

function createPtyRecord(ptyId = 'pty-1'): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test fixture holding only fields read by pasteStartupDraftInCustody.
  return {
    ptyId,
    incarnationId: 'inc-1',
    connected: true,
    exitCode: null
  } as unknown as RuntimePtyWorktreeRecord
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('switch-off parity: pasteStartupDraftInCustody', () => {
  it('writes a >16KB startup draft containing emoji in one atomic bracketed paste without surrogate corruption', async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    vi.useFakeTimers()
    const pty = createPtyRecord('pty-1')
    const rawWrites: string[] = []
    const listeners = new Set<(data: string) => void>()
    const controller = new AbortController()

    const host: StartupDraftCustodyHost = {
      readiness: {
        getPtyId: () => pty.ptyId,
        getForegroundProcess: async () => 'zsh',
        subscribeToData: (_ptyId, listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        readRecentOutput: () => undefined,
        write: (_ptyId, data) => {
          rawWrites.push(data)
        }
      },
      waiters: new RuntimeTerminalWaiterRegistry(),
      readPty: (id) => (id === pty.ptyId ? pty : undefined),
      lifecycleSignal: () => controller.signal,
      isStopRequested: () => false
    }

    // 16382 ASCII bytes + 4-byte emoji ('🚀' = \uD83D\uDE80) crosses AGENT_DRAFT_PASTE_CHUNK_MAX_BYTES (16384).
    const draftContent = `${'a'.repeat(16 * 1024 - 2)}🚀tail`

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: draftContent
    })

    for (const listener of listeners) {
      listener('\x1b[?2004h')
    }
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(rawWrites).toEqual([`\x1b[200~${draftContent}\x1b[201~`])
  })

  it('does not leave terminal stuck in open bracketed-paste mode if a write fails mid-paste', async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    vi.useFakeTimers()
    const pty = createPtyRecord('pty-1')
    const rawWrites: string[] = []
    const listeners = new Set<(data: string) => void>()
    const controller = new AbortController()
    let callCount = 0

    const host: StartupDraftCustodyHost = {
      readiness: {
        getPtyId: () => pty.ptyId,
        getForegroundProcess: async () => 'zsh',
        subscribeToData: (_ptyId, listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        readRecentOutput: () => undefined,
        write: (_ptyId, data) => {
          callCount += 1
          if (callCount === 2) {
            throw new Error('simulated_mid_paste_write_failure')
          }
          rawWrites.push(data)
        }
      },
      waiters: new RuntimeTerminalWaiterRegistry(),
      readPty: (id) => (id === pty.ptyId ? pty : undefined),
      lifecycleSignal: () => controller.signal,
      isStopRequested: () => false
    }

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'hello world'
    })

    for (const listener of listeners) {
      listener('\x1b[?2004h')
    }
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    const combined = rawWrites.join('')
    const openCount = combined.split('\x1b[200~').length - 1
    const closeCount = combined.split('\x1b[201~').length - 1
    expect(openCount).toBe(1)
    expect(closeCount).toBe(1)
  })
})
