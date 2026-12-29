import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { RuntimeTerminalWaiterRegistry } from '../../terminal/wait/terminal-waiter-registry'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { pasteStartupDraftInCustody, type StartupDraftCustodyHost } from './startup-draft-custody'

function expectedDraftWrites(text: string, submit = false) {
  return [
    { ptyId: 'pty-1', data: '\x1b[200~', inputKind: 'launch' },
    { ptyId: 'pty-1', data: text, inputKind: 'launch' },
    { ptyId: 'pty-1', data: '\x1b[201~', inputKind: 'launch' },
    ...(submit ? [{ ptyId: 'pty-1', data: '\r', inputKind: 'launch' }] : [])
  ]
}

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

    expect(writes).toEqual(expectedDraftWrites('echo should-not-run'))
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
    expect(writes).toEqual(expectedDraftWrites('fix the bug', true))
  })
})

describe('pasteStartupDraftInCustody Step process ownership', () => {
  async function runStepDraft(options: {
    keys: (string | undefined)[]
    hook: boolean
    content?: string
  }): Promise<{ writes: { ptyId: string; data: string; inputKind: string }[] }> {
    vi.useRealTimers()
    vi.useFakeTimers()
    setPluginHookRunner(null)
    if (options.hook) {
      registerEnterEnablingHook()
    }
    let reads = 0
    const readForeground = async (
      _ptyId: string,
      _agent: unknown,
      exact?: { named: boolean; foregroundProcessKey?: string }
    ) => {
      const key = options.keys[Math.min(reads, options.keys.length - 1)]
      reads += 1
      if (exact) {
        exact.named = key !== undefined
        if (key !== undefined) {
          exact.foregroundProcessKey = key
        }
      }
      return 'agent' as const
    }
    const { host, writes, emitData } = createHost({ readForeground })
    pasteStartupDraftInCustody(host, 'term-1', {
      agent: 'step',
      content: options.content ?? 'fix the bug'
    })
    emitData('\x1b[?2004h')
    await vi.advanceTimersByTimeAsync(1600)
    for (let i = 0; i < 64; i += 1) {
      await Promise.resolve()
    }
    return { writes }
  }

  it('pastes a Step draft and hook-added Enter only while the same instance stays verified', async () => {
    expect((await runStepDraft({ keys: ['step-a'], hook: false })).writes).toEqual(
      expectedDraftWrites('fix the bug')
    )
    expect((await runStepDraft({ keys: ['step-a'], hook: true })).writes).toEqual(
      expectedDraftWrites('fix the bug', true)
    )
  })

  it('refuses a Step draft when another verified instance replaces it before the write', async () => {
    expect((await runStepDraft({ keys: ['step-a', 'step-b'], hook: true })).writes).toEqual([])
    expect((await runStepDraft({ keys: ['step-a', 'step-b'], hook: false })).writes).toEqual([])
  })

  it('refuses a Step draft when no host process proof is verified', async () => {
    expect((await runStepDraft({ keys: [undefined], hook: false })).writes).toEqual([])
  })

  it('closes an interrupted paste only if the same Step regains foreground proof', async () => {
    const interrupted = (next: string) =>
      runStepDraft({ keys: ['step-a', 'step-a', undefined, next], hook: true })
    expect((await interrupted('step-a')).writes.map(({ data }) => data)).toEqual([
      '\x1b[200~',
      '\x1b[201~'
    ])
    expect((await interrupted('step-b')).writes.map(({ data }) => data)).toEqual(['\x1b[200~'])
  })

  it('withholds Step hooked Enter when another verified instance replaced it after the paste', async () => {
    expect(
      (await runStepDraft({ keys: ['step-a', 'step-a', 'step-a', 'step-a', 'step-b'], hook: true }))
        .writes
    ).toEqual(expectedDraftWrites('fix the bug'))
  })
})
