import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  readExactAgentForeground,
  readLaunchedAgentForeground
} from '../../terminal/wait/launched-agent-foreground'
import { RuntimeTerminalWaiterRegistry } from '../../terminal/wait/terminal-waiter-registry'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { pasteStartupDraftInCustody, type StartupDraftCustodyHost } from './startup-draft-custody'

function createPtyRecord(ptyId = 'pty-1'): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: custody reads only ptyId, incarnationId, connected, and exit state.
  return {
    ptyId,
    incarnationId: 'inc-1',
    connected: true,
    exitCode: null
  } as unknown as RuntimePtyWorktreeRecord
}

function registerEnterEnablingHook(rewrittenText?: string): void {
  setPluginHookRunner({
    wants: (event) => event === 'terminal.send',
    run: async (_event, payload) => {
      const record =
        typeof payload === 'object' && payload !== null
          ? Object.fromEntries(Object.entries(payload))
          : {}
      return {
        kind: 'continue',
        payload: {
          ...record,
          ...(rewrittenText !== undefined ? { text: rewrittenText } : {}),
          enter: true
        }
      }
    }
  })
}

function createHost(overrides: Partial<StartupDraftCustodyHost> = {}): {
  host: StartupDraftCustodyHost
  writes: { ptyId: string; data: string; inputKind: string }[]
  emitData: (chunk: string) => void
} {
  const pty = createPtyRecord('pty-1')
  const writes: { ptyId: string; data: string; inputKind: string }[] = []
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
      write: (ptyId, data, inputKind) => {
        writes.push({ ptyId, data, inputKind })
      }
    },
    waiters: new RuntimeTerminalWaiterRegistry(),
    readPty: (id) => (id === pty.ptyId ? pty : undefined),
    lifecycleSignal: () => controller.signal,
    isStopRequested: () => false,
    ...overrides
  }
  return {
    host,
    writes,
    emitData: (chunk: string) => {
      for (const listener of listeners) {
        listener(chunk)
      }
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  setPluginHookRunner(null)
  vi.useRealTimers()
})

describe('pasteStartupDraftInCustody hook-added Enter guard', () => {
  it('refuses draft and Enter when foreground proves an exited shell', async () => {
    vi.useFakeTimers()
    registerEnterEnablingHook()
    const { host, writes, emitData } = createHost({
      readForeground: async () => 'shell'
    })

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'echo should-not-run'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([])
  })

  it.each([
    ['unprovable/unknown foreground', async () => 'unknown' as const],
    [
      'foreground inspection error',
      async () => {
        throw new Error('inspect_failed')
      }
    ]
  ])('withholds hook-added Enter but preserves draft on %s', async (_label, readForeground) => {
    vi.useFakeTimers()
    registerEnterEnablingHook()
    const { host, writes, emitData } = createHost({ readForeground })

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'echo should-not-run'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([
      { ptyId: 'pty-1', data: '\x1b[200~echo should-not-run\x1b[201~', inputKind: 'launch' }
    ])
  })

  it('withholds hook-added Enter when foreground inspection times out', async () => {
    vi.useFakeTimers()
    registerEnterEnablingHook()
    const { host, writes, emitData } = createHost({
      readForeground: () => new Promise(() => {})
    })

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'echo timed-out'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(5000)
    await flushMicrotasks()

    expect(writes).toEqual([
      { ptyId: 'pty-1', data: '\x1b[200~echo timed-out\x1b[201~', inputKind: 'launch' }
    ])
  })

  it('withholds hook-added Enter when host cannot read foreground', async () => {
    vi.useFakeTimers()
    registerEnterEnablingHook()
    const { host, writes, emitData } = createHost()

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'echo no-reader'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([
      { ptyId: 'pty-1', data: '\x1b[200~echo no-reader\x1b[201~', inputKind: 'launch' }
    ])
  })

  it('writes nothing when hook clears text and adds Enter on an unproven foreground', async () => {
    vi.useFakeTimers()
    registerEnterEnablingHook('')
    const { host, writes, emitData } = createHost({
      readForeground: async () => 'unknown'
    })

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'draft'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([])
  })

  it('withholds hook-added Enter on legacy SSH relays that lack foreground evidence and confirmation', async () => {
    vi.useFakeTimers()
    registerEnterEnablingHook()
    // Legacy SSH relay: no foregroundObservation, no foregroundProcessEvidence, no confirmForegroundProcess, only cached name.
    const legacySshController = {
      getForegroundProcess: async () => 'claude',
      inspectProcess: async () => ({ foregroundProcess: 'claude', hasChildProcesses: true }),
      confirmForegroundProcess: undefined
    }
    const { host, writes, emitData } = createHost({
      readForeground: (ptyId, agent) =>
        readExactAgentForeground(
          {
            readLaunchedAgentForeground: (id, targetAgent, exact) =>
              readLaunchedAgentForeground(
                legacySshController,
                { remote: true, windows: false },
                id,
                targetAgent,
                undefined,
                exact
              )
          },
          legacySshController,
          ptyId,
          agent
        )
    })

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'echo stale-ssh-cache'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([
      { ptyId: 'pty-1', data: '\x1b[200~echo stale-ssh-cache\x1b[201~', inputKind: 'launch' }
    ])
  })

  it('submits hook-added Enter when foreground positively confirms agent', async () => {
    vi.useFakeTimers()
    registerEnterEnablingHook()
    const readForeground = vi.fn(async () => 'agent' as const)
    const { host, writes, emitData } = createHost({ readForeground })

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'fix the bug'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(readForeground).toHaveBeenCalledWith('pty-1', 'claude')
    expect(writes).toEqual([
      { ptyId: 'pty-1', data: '\x1b[200~fix the bug\x1b[201~\r', inputKind: 'launch' }
    ])
  })

  it('keeps non-Enter startup drafts working without requiring foreground proof', async () => {
    vi.useFakeTimers()
    const readForeground = vi.fn(async () => 'unknown' as const)
    const { host, writes, emitData } = createHost({ readForeground })

    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'claude',
      content: 'draft only'
    })

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(readForeground).not.toHaveBeenCalled()
    expect(writes).toEqual([
      { ptyId: 'pty-1', data: '\x1b[200~draft only\x1b[201~', inputKind: 'launch' }
    ])
  })
})

// The switch off, as a shipped build has it: nobody else pastes this draft or says it was not sent.
describe('pasteStartupDraftInCustody caller guard', () => {
  it('writes no startup draft once its request ended as the agent became ready', async () => {
    vi.useFakeTimers()
    const request = new AbortController()
    const notPasted = vi.fn()
    const { host, writes, emitData } = createHost()

    pasteStartupDraftInCustody(
      host,
      'term-1',
      { agent: 'claude', content: 'Run the tests.' },
      notPasted,
      { signal: request.signal }
    )
    // Ready and ended in the same instant: the agent's reply arrived after the abort.
    request.abort()
    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([])
    expect(notPasted).toHaveBeenCalledOnce()
  })

  it('writes no startup draft once its caller is refused before the write', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const notPasted = vi.fn()
    const { host, writes, emitData } = createHost()

    pasteStartupDraftInCustody(
      host,
      'term-1',
      { agent: 'claude', content: 'Run the tests.' },
      notPasted,
      {
        assertBeforePromptWrite: () => {
          throw new Error('plugin_approval_revoked')
        }
      }
    )

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([])
    expect(notPasted).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it('hears nothing of a draft that was pasted', async () => {
    vi.useFakeTimers()
    const notPasted = vi.fn()
    const { host, writes, emitData } = createHost()

    pasteStartupDraftInCustody(
      host,
      'term-1',
      { agent: 'claude', content: 'Run the tests.' },
      notPasted,
      { assertBeforePromptWrite: () => {} }
    )

    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    await flushMicrotasks()

    expect(writes).toEqual([
      { ptyId: 'pty-1', data: '\x1b[200~Run the tests.\x1b[201~', inputKind: 'launch' }
    ])
    expect(notPasted).not.toHaveBeenCalled()
  })
})
