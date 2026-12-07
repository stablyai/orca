import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CARRIED_EXIT_WATCH_MS,
  CARRIED_LAUNCH_POLL_MS,
  noteCarriedExitWhenDone,
  waitForCarriedLaunch,
  watchCarriedLaunch
} from './wait-for-carried-launch'
import {
  DOUBAO_ADAPTER_MARKER_OPEN,
  DOUBAO_ADAPTER_EXIT_DETAIL,
  DOUBAO_ADAPTER_SIGNAL_DETAIL,
  doubaoAdapterEndLineNonce,
  isDoubaoAdapterEndLine
} from '../../../../../../../../shared/agent-launch/startup/doubao-worker-adapter-contract'

afterEach(() => {
  vi.useRealTimers()
  for (const path of receiptFilesToClean.splice(0)) {
    try {
      rmSync(path)
    } catch {
      // Already gone is fine.
    }
  }
})

const receiptFilesToClean: string[] = []

type WaitTerminalOptions = {
  condition: string
  timeoutMs?: number
  signal?: AbortSignal
}

/** Production exit-wait semantics: a settled exit resolves; the budget rejecting as 'timeout'
 *  means the terminal survived the window; an aborted wait rejects as 'request_aborted'; the
 *  registry throwing 'terminal_handle_stale' means it no longer names this terminal (the one-shot
 *  ended — the registry removes a handle only after its process ended); any other failure is an
 *  unknown, not evidence either way. */
function exitWait(options: {
  mode: 'exit' | 'survives' | 'never' | 'stale' | 'error'
  resolveExitAtMs?: number
}): (handle: string, options: WaitTerminalOptions) => Promise<never> {
  return (_handle: string, waitOptions: WaitTerminalOptions) => {
    expect(waitOptions.condition).toBe('exit')
    if (options.mode === 'stale') {
      return Promise.reject(new Error('terminal_handle_stale')) as Promise<never>
    }
    if (options.mode === 'error') {
      return Promise.reject(new Error('daemon connection refused')) as Promise<never>
    }
    if (options.mode === 'exit') {
      return new Promise((resolve, reject) => {
        const abort = (): void => reject(new Error('request_aborted'))
        waitOptions.signal?.addEventListener('abort', abort, { once: true })
        setTimeout(() => {
          waitOptions.signal?.removeEventListener('abort', abort)
          resolve({
            handle: _handle,
            condition: 'exit',
            satisfied: true,
            status: 'exited' as const
          } as never)
        }, options.resolveExitAtMs ?? 50)
      }) as Promise<never>
    }
    if (options.mode === 'survives') {
      return new Promise((_, reject) => {
        const abort = (): void => reject(new Error('request_aborted'))
        waitOptions.signal?.addEventListener('abort', abort, { once: true })
        setTimeout(() => {
          waitOptions.signal?.removeEventListener('abort', abort)
          reject(new Error('timeout'))
        }, waitOptions.timeoutMs ?? 500)
      }) as Promise<never>
    }
    return new Promise<never>((_, reject) => {
      const abort = (): void => reject(new Error('request_aborted'))
      waitOptions.signal?.addEventListener('abort', abort, { once: true })
      // Production wait() rejects as 'timeout' once its budget is spent.
      setTimeout(() => {
        waitOptions.signal?.removeEventListener('abort', abort)
        reject(new Error('timeout'))
      }, waitOptions.timeoutMs ?? 500)
    }) as Promise<never>
  }
}

function runtimeWith(args: {
  verdict: () => unknown
  waitForTerminal?: (handle: string, options: WaitTerminalOptions) => Promise<never>
  readTerminal?: (handle: string, options: unknown) => Promise<{ tail: readonly string[] }>
}): { getPtyLivenessVerdict: () => unknown; waitForTerminal?: (handle: string, options: WaitTerminalOptions) => Promise<never>; readTerminal?: (handle: string, options: unknown) => Promise<{ tail: readonly string[] }> } {
  return {
    getPtyLivenessVerdict: args.verdict,
    ...(args.waitForTerminal ? { waitForTerminal: args.waitForTerminal } : {}),
    ...(args.readTerminal ? { readTerminal: args.readTerminal } : {})
  }
}

describe('adapter end-marker contract (drift guard)', () => {
  it('the shipped adapter writes per-launch-nonce markers byte-identical to the shared constants and always writes a receipt', () => {
    const adapterPath = fileURLToPath(new URL('../../../../../../../../shared/agent-launch/startup/doubao-worker-adapter.mjs', import.meta.url))
    const source = readFileSync(adapterPath, 'utf8')
    // The adapter's marker writer carries the shared open literal and nonce; the call sites carry the suffixes.
    expect(source).toContain('`orca-doubao-adapter[${EXIT_NONCE}]: cli ${detail}')
    expect(source).toContain('writeExitMarker(`exited (code ${exitCode})`)')
    expect(source).toContain("writeExitMarker('exited (code 127)')")
    expect(source).toContain('writeExitMarker(`terminated by signal ${signal}`)')
    // Per-launch binding: a fresh random nonce per launch, and the adapter is its only writer.
    expect(source).toContain('randomBytes(8).toString(\'hex\')')
    expect(source).toContain("'orca-doubao-adapter-exit'")
    // The receipt names this terminal handle and the receipt time — what the watcher verifies.
    expect(source).toContain('terminalHandle: process.env.ORCA_TERMINAL_HANDLE ?? null')
    expect(source).toContain('endedAt: Date.now()')
    // The nonce must NOT ride the child's environment (the adapter generates it, never forwards it).
    expect(source).not.toContain('[ORCA_WORKER_EXIT_NONCE]')
    expect(DOUBAO_ADAPTER_MARKER_OPEN).toBe('orca-doubao-adapter[')
    expect(DOUBAO_ADAPTER_EXIT_DETAIL).toBe(']: cli exited (code ')
    expect(DOUBAO_ADAPTER_SIGNAL_DETAIL).toBe(']: cli terminated by signal ')
  })

  it('extracts the per-launch nonce only from complete marker lines', () => {
    const nonce = 'a1b2c3d4e5f60718'
    expect(doubaoAdapterEndLineNonce(`${DOUBAO_ADAPTER_MARKER_OPEN}${nonce}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`)).toBe(nonce)
    expect(doubaoAdapterEndLineNonce(`${DOUBAO_ADAPTER_MARKER_OPEN}${nonce}${DOUBAO_ADAPTER_SIGNAL_DETAIL}SIGTERM)`)).toBe(nonce)
    // Old nonce-less markers, wrong nonce shapes, echoes and plain output extract nothing.
    expect(doubaoAdapterEndLineNonce('orca-doubao-adapter: cli exited (code 0)')).toBeNull()
    expect(doubaoAdapterEndLineNonce(`${DOUBAO_ADAPTER_MARKER_OPEN}deadbeef${DOUBAO_ADAPTER_EXIT_DETAIL}0)`)).toBeNull()
    expect(doubaoAdapterEndLineNonce(`${DOUBAO_ADAPTER_MARKER_OPEN}${nonce}${DOUBAO_ADAPTER_EXIT_DETAIL}xyz)`)).toBeNull()
    expect(doubaoAdapterEndLineNonce('task output line')).toBeNull()
    expect(isDoubaoAdapterEndLine(`${DOUBAO_ADAPTER_MARKER_OPEN}${nonce}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, nonce)).toBe(true)
    expect(isDoubaoAdapterEndLine(`${DOUBAO_ADAPTER_MARKER_OPEN}${nonce}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, '0123456789abcdef')).toBe(false)
  })
})

describe('carried-launch liveness probing', () => {
  it('takes a verdict-map live marker without touching the terminal exit wait', async () => {
    const runtime = runtimeWith({
      verdict: () => ({ status: 'live', ptyIds: ['pty-1'] })
    })
    const verdict = await waitForCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: 'pty-1',
      timeoutMs: 5_000
    })
    expect(verdict).toEqual({ kind: 'live' })
  })

  it('falls back to the terminal exit wait when the verdict map is silent, and reads a settled exit', async () => {
    let exitProbeCalls = 0
    const runtime = runtimeWith({
      verdict: () => ({ status: 'unverifiable', reason: 'silent' }),
      waitForTerminal: (handle, options) => {
        exitProbeCalls += 1
        return exitWait({ mode: 'exit', resolveExitAtMs: 50 })(handle, options)
      }
    })
    const verdict = await waitForCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: 'pty-1',
      handle: 'term_1',
      timeoutMs: 5_000
    })
    expect(verdict).toEqual({ kind: 'exited' })
    expect(exitProbeCalls).toBeGreaterThan(0)
  })

  it('reads a terminal that survives its exit-wait window as live (production timeout semantics)', async () => {
    const runtime = runtimeWith({
      verdict: () => ({ status: 'unverifiable', reason: 'silent' }),
      waitForTerminal: (handle, options) => exitWait({ mode: 'survives' })(handle, options)
    })
    const verdict = await waitForCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: 'pty-1',
      handle: 'term_1',
      timeoutMs: 5_000
    })
    expect(verdict).toEqual({ kind: 'live' })
  })

  it('keeps polling until its budget is spent when every probe stays unverifiable', async () => {
    vi.useFakeTimers()
    let exitProbeCalls = 0
    const runtime = runtimeWith({
      verdict: () => ({ status: 'unverifiable', reason: 'silent' }),
      waitForTerminal: (handle, options) => {
        exitProbeCalls += 1
        return exitWait({ mode: 'stale' })(handle, options)
      }
    })
    const wait = waitForCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: 'pty-1',
      handle: 'term_1',
      timeoutMs: 2_000
    })
    const verdict = await vi.advanceTimersByTimeAsync(2_000).then(() => wait)
    expect(verdict).toEqual({ kind: 'unverifiable', reason: 'silent' })
    expect(exitProbeCalls).toBeGreaterThan(0)
  })

  it('probes through the terminal handle when there is no recorded launch PTY at all', async () => {
    const runtime = runtimeWith({
      verdict: () => ({ status: 'unverifiable', reason: 'no such PTY' }),
      waitForTerminal: (handle, options) => exitWait({ mode: 'exit', resolveExitAtMs: 50 })(handle, options)
    })
    const verdict = await waitForCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: null,
      handle: 'term_1',
      timeoutMs: 5_000
    })
    expect(verdict).toEqual({ kind: 'exited' })
  })
})

describe('background carried-launch watch', () => {
  it('hands over once and reports live when the probe proves the adapter live', async () => {
    let probes = 0
    const runtime = runtimeWith({
      verdict: () => (++probes < 2 ? { status: 'unverifiable' } : { status: 'live', ptyIds: ['pty-1'] }),
      waitForTerminal: (handle, options) => exitWait({ mode: 'survives' })(handle, options)
    })
    const onLive = vi.fn(async () => {})
    const onExited = vi.fn(async () => {})
    const ended = await watchCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: () => 'pty-1',
      handle: 'term_1',
      timeoutMs: 10 * 60_000,
      signal: new AbortController().signal,
      deadlineSignal: new AbortController().signal,
      onLive,
      onExited
    })
    expect(ended).toBe('live')
    expect(onLive).toHaveBeenCalledTimes(1)
    expect(onExited).not.toHaveBeenCalled()
  })

  it('reports deadline instead of returning silently when the clock spends out without a verdict', async () => {
    vi.useFakeTimers()
    const runtime = runtimeWith({
      verdict: () => ({ status: 'unverifiable', reason: 'silent' }),
      waitForTerminal: (handle, options) => exitWait({ mode: 'stale' })(handle, options)
    })
    const deadlineController = new AbortController()
    const onLive = vi.fn(async () => {})
    const watch = watchCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: () => 'pty-1',
      handle: 'term_1',
      timeoutMs: 10 * 60_000,
      signal: new AbortController().signal,
      deadlineSignal: deadlineController.signal,
      onLive,
      onExited: vi.fn(async () => {})
    })
    const ended = await vi.advanceTimersByTimeAsync(11 * 60_000).then(async () => {
      deadlineController.abort()
      return await watch
    })
    expect(ended).toBe('deadline')
    expect(onLive).not.toHaveBeenCalled()
  })

  it('reports cancelled when the start itself is cancelled', async () => {
    vi.useFakeTimers()
    const runtime = runtimeWith({
      verdict: () => ({ status: 'unverifiable', reason: 'silent' }),
      waitForTerminal: (handle, options) => exitWait({ mode: 'stale' })(handle, options)
    })
    const startController = new AbortController()
    const watch = watchCarriedLaunch({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the probed surface
      runtime: runtime as never,
      ptyId: () => 'pty-1',
      handle: 'term_1',
      timeoutMs: 10 * 60_000,
      signal: startController.signal,
      deadlineSignal: new AbortController().signal,
      onLive: vi.fn(async () => {}),
      onExited: vi.fn(async () => {})
    })
    const ended = await vi.advanceTimersByTimeAsync(1_000).then(async () => {
      startController.abort()
      return await watch
    })
    expect(ended).toBe('cancelled')
  })
})

describe('carried exit watcher window (CARRIED_EXIT_WATCH_MS)', () => {
  it('keeps listening far past any plausible one-shot task — the old ten-minute window stranded late exits at outcome_unknown', () => {
    expect(CARRIED_EXIT_WATCH_MS).toBeGreaterThanOrEqual(6 * 60 * 60_000)
  })
})

describe('carried exit watcher (noteCarriedExitWhenDone)', () => {
  function fakeDb(): { db: { prepare: () => { get: () => { sequence: number | null } } }; recordAttemptObservation: ReturnType<typeof vi.fn> } {
    return {
      db: { prepare: () => ({ get: () => ({ sequence: null }) }) },
      recordAttemptObservation: vi.fn()
    }
  }

  it('records the stopped process-turn fact when the registry keeps missing the terminal handle', async () => {
    vi.useFakeTimers()
    const runtime = {
      ...runtimeWith({
        verdict: () => null,
        // Every poll finds the registry no longer names the handle: confirmed across
        // consecutive polls, that is the one-shot's end.
        waitForTerminal: (handle, options) => exitWait({ mode: 'stale' })(handle, options)
      }),
      getRuntimeId: () => 'runtime-test-1'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_1',
      launchedAt: Date.now(),
      ptyId: () => 'pty-1',
      handle: 'term_1'
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(db.recordAttemptObservation).toHaveBeenCalledTimes(1)
    const fact = db.recordAttemptObservation.mock.calls[0][0] as { id: string; facet: string; payload: Record<string, string> }
    expect(fact.id).toBe('worker-start-exit:ctx_watch_1')
    expect(fact.facet).toBe('process_turn')
    expect(fact.payload).toMatchObject({ process: 'stopped', turn: 'finished' })
  })

  it('does not record an exit when a single stale reject is followed by a probe that finds the terminal again', async () => {
    vi.useFakeTimers()
    let calls = 0
    const runtime = {
      ...runtimeWith({
        verdict: () => null,
        waitForTerminal: (handle, options) => {
          calls += 1
          // One stale reject is also what a renderer graph retirement looks like: the
          // terminal returns with the reloaded graph and the watch must keep pending.
          return calls === 1
            ? exitWait({ mode: 'stale' })(handle, options)
            : exitWait({ mode: 'survives' })(handle, options)
        }
      }),
      getRuntimeId: () => 'runtime-test-6'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_6',
      launchedAt: Date.now(),
      ptyId: () => 'pty-1',
      handle: 'term_1'
    })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('does not record an exit when stale rejects are not consecutive (an unknown broke the streak)', async () => {
    vi.useFakeTimers()
    let calls = 0
    const runtime = {
      ...runtimeWith({
        verdict: () => null,
        waitForTerminal: (handle, options) => {
          calls += 1
          // stale, unknown, stale, then live: the unknown breaks confirmation so neither
          // stale counts toward it.
          if (calls === 1 || calls === 3) return exitWait({ mode: 'stale' })(handle, options)
          if (calls === 2) return exitWait({ mode: 'error' })(handle, options)
          return exitWait({ mode: 'survives' })(handle, options)
        }
      }),
      getRuntimeId: () => 'runtime-test-7'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_7',
      launchedAt: Date.now(),
      ptyId: () => 'pty-1',
      handle: 'term_1'
    })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(calls).toBeGreaterThanOrEqual(4)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('records the stopped process-turn fact when the exit wait settles while watching', async () => {
    vi.useFakeTimers()
    const runtime = {
      ...runtimeWith({
        verdict: () => null,
        waitForTerminal: (handle, options) => exitWait({ mode: 'exit', resolveExitAtMs: 50 })(handle, options)
      }),
      getRuntimeId: () => 'runtime-test-2'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_2',
      launchedAt: Date.now(),
      ptyId: () => 'pty-1',
      handle: 'term_1'
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(db.recordAttemptObservation).toHaveBeenCalledTimes(1)
    const fact = db.recordAttemptObservation.mock.calls[0][0] as { id: string }
    expect(fact.id).toBe('worker-start-exit:ctx_watch_2')
  })

  it('keeps watching while the probe proves the one-shot still live', async () => {
    vi.useFakeTimers()
    const runtime = {
      ...runtimeWith({
        verdict: () => null,
        waitForTerminal: (handle, options) => exitWait({ mode: 'survives' })(handle, options)
      }),
      getRuntimeId: () => 'runtime-test-3'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_3',
      launchedAt: Date.now(),
      ptyId: () => 'pty-1',
      handle: 'term_1'
    })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('does not record an exit fact and keeps watching when the probe fails with an unknown error', async () => {
    vi.useFakeTimers()
    let failures = 0
    const runtime = {
      ...runtimeWith({
        verdict: () => null,
        waitForTerminal: (handle, options) => {
          failures += 1
          if (failures <= 5) {
            return exitWait({ mode: 'error' })(handle, options)
          }
          // Recovery proves the watch survived the unknown failures; still no exit evidence.
          return exitWait({ mode: 'survives' })(handle, options)
        }
      }),
      getRuntimeId: () => 'runtime-test-4'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_4',
      launchedAt: Date.now(),
      ptyId: () => 'pty-1',
      handle: 'term_1'
    })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(failures).toBeGreaterThan(1)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('stays silent past the old ten-minute window when every probe fails with an unknown error', async () => {
    vi.useFakeTimers()
    const runtime = {
      ...runtimeWith({
        verdict: () => null,
        waitForTerminal: (handle, options) => exitWait({ mode: 'error' })(handle, options)
      }),
      getRuntimeId: () => 'runtime-test-5'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_5',
      launchedAt: Date.now(),
      ptyId: () => 'pty-1',
      handle: 'term_1'
    })
    // Advance just past the old ten-minute window: the watch must still be pending (no fact),
    // and the window floor test above pins that the real cap is much longer. Advancing the full
    // 24h here would loop hundreds of thousands of fake-timer polls for no added signal.
    await vi.advanceTimersByTimeAsync(10 * 60_000 + CARRIED_LAUNCH_POLL_MS)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })
})

describe('carried exit watcher — pane-screen end evidence (production one-shot case)', () => {
  // Fixed per-launch nonces (16 hex chars each) so receipts can be written for them.
  const NONCE = 'a1b2c3d4e5f60718'
  const STALE_NONCE = 'ff11ee22dd33cc44'
  const LAUNCHED_AT = 1_000
  /** Write a receipt the way the adapter would: only the adapter process knows the nonce. */
  function writeReceipt(nonce: string, receipt: { terminalHandle?: string; endedAt: number; nonce?: string }): void {
    const dir = join(tmpdir(), 'orca-doubao-adapter-exit')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${nonce}.json`)
    writeFileSync(path, JSON.stringify({ nonce, terminalHandle: 'term_1', childPid: 4242, detail: 'exited (code 0)', ...receipt }))
    receiptFilesToClean.push(path)
  }
  function fakeDb(): {
    db: { prepare: () => { get: () => { sequence: number | null } } }
    recordAttemptObservation: ReturnType<typeof vi.fn>
  } {
    return {
      db: { prepare: () => ({ get: () => ({ sequence: null }) }) },
      recordAttemptObservation: vi.fn()
    }
  }
  function startWatcher(overrides: {
    tail: readonly string[]
    dispatchId: string
    handle?: string
    launchedAt?: number
  }): ReturnType<typeof fakeDb> {
    const runtime = {
      ...runtimeWith({
        // Production: the pane's shell host keeps the PTY live after the one-shot ends.
        verdict: () => ({ status: 'live', ptyIds: ['pty-1'] }),
        readTerminal: () => Promise.resolve({ tail: overrides.tail })
      }),
      getRuntimeId: () => `runtime-${overrides.dispatchId}`
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: overrides.dispatchId,
      ptyId: () => 'pty-1',
      handle: overrides.handle ?? 'term_1',
      launchedAt: overrides.launchedAt ?? LAUNCHED_AT
    })
    return db
  }

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

  it('records the stopped process-turn fact when the pane is live, the marker carries this launch nonce, and the adapter receipt verifies', async () => {
    writeReceipt(NONCE, { endedAt: LAUNCHED_AT + 100 })
    const db = startWatcher({
      tail: ['run13-A spec', `${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_1'
    })
    await sleep(600)
    expect(db.recordAttemptObservation).toHaveBeenCalledTimes(1)
    const fact = db.recordAttemptObservation.mock.calls[0][0] as { id: string; facet: string; payload: Record<string, string> }
    expect(fact.id).toBe('worker-start-exit:ctx_watch_pane_1')
    expect(fact.facet).toBe('process_turn')
    expect(fact.payload).toMatchObject({ process: 'stopped', turn: 'finished' })
  })

  it('records the fact when the adapter reports a signal termination on a live pane (receipt verified)', async () => {
    writeReceipt(NONCE, { endedAt: LAUNCHED_AT + 100 })
    const db = startWatcher({
      tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_SIGNAL_DETAIL}SIGTERM`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_2'
    })
    await sleep(600)
    expect(db.recordAttemptObservation).toHaveBeenCalledTimes(1)
  })

  it('keeps watching and writes no fact while a live pane shows no marker (fail-open preserved)', async () => {
    const db = startWatcher({ tail: ['task output', 'PS D:\\>'], dispatchId: 'ctx_watch_pane_3' })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('treats a pane read failure as unknown, then accepts a verified marker once reads recover', async () => {
    let reads = 0
    writeReceipt(NONCE, { endedAt: LAUNCHED_AT + 100 })
    const runtime = {
      ...runtimeWith({
        verdict: () => ({ status: 'live', ptyIds: ['pty-1'] }),
        readTerminal: () => {
          reads += 1
          if (reads <= 4) return Promise.reject(new Error('screen unavailable'))
          return Promise.resolve({ tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'] })
        }
      }),
      getRuntimeId: () => 'runtime-test-pane-4'
    }
    const db = fakeDb()
    noteCarriedExitWhenDone({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- unit fixture shapes only the watched surface
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- fake db shapes only the fact-writing surface
      db: db as never,
      dispatchId: 'ctx_watch_pane_4',
      ptyId: () => 'pty-1',
      handle: 'term_1',
      launchedAt: LAUNCHED_AT
    })
    await sleep(2_600)
    expect(reads).toBeGreaterThan(1)
    expect(db.recordAttemptObservation).toHaveBeenCalledTimes(1)
  })

  it('does NOT mistake a previous round marker on a REUSED pane (same handle, SAME task spec) for this round end — the stale receipt predates this launch', async () => {
    // xiha counterexample 1: same pane/handle reused, task.spec identical, screen still holds the
    // last round's legitimate marker (identical nonce under any content-derived scheme). The
    // per-launch random nonce differs, and even its receipt predates this launch.
    writeReceipt(STALE_NONCE, { endedAt: LAUNCHED_AT - 5_000 })
    const db = startWatcher({
      tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${STALE_NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_5'
    })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('does NOT mistake an old nonce-less marker (built before the receipt contract) for end evidence', async () => {
    const db = startWatcher({
      tail: ['orca-doubao-adapter: cli exited (code 0)', 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_6'
    })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('does NOT mistake an echo of the task text or a marker-shaped line with no receipt for end evidence', async () => {
    // xiha counterexample 2: this round's child is still live but its output carries text shaped
    // like the current marker. The child never receives the per-launch nonce, and only the
    // adapter can write the receipt — with no receipt file the line stays unproven.
    const db = startWatcher({
      tail: [
        'the task text may quote anything, including adapter wording',
        `${DOUBAO_ADAPTER_MARKER_OPEN}deadbeef00112233${DOUBAO_ADAPTER_EXIT_DETAIL}0)`,
        'PS D:\\>'
      ],
      dispatchId: 'ctx_watch_pane_7'
    })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('writes no fact from a marker whose nonce has NO receipt file (screen text alone is never a process fact)', async () => {
    // Even a complete, current-shaped marker is not evidence without the adapter's receipt.
    const db = startWatcher({
      tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_8'
    })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('writes no fact when the receipt exists but names a DIFFERENT terminal handle', async () => {
    writeReceipt(NONCE, { terminalHandle: 'term_other', endedAt: LAUNCHED_AT + 100 })
    const db = startWatcher({
      tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_9'
    })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('writes no fact when the receipt exists but was written before this launch (a stale round receipt)', async () => {
    writeReceipt(NONCE, { endedAt: LAUNCHED_AT - 1 })
    const db = startWatcher({
      tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_10'
    })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('writes no fact when the receipt nonce does not match the screen marker', async () => {
    writeReceipt('0123456789abcdef', { endedAt: LAUNCHED_AT + 100 })
    const db = startWatcher({
      tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_11'
    })
    await sleep(1_100)
    expect(db.recordAttemptObservation).not.toHaveBeenCalled()
  })

  it('accepts a marker whose receipt lands between watcher polls (exit before first poll still verified)', async () => {
    // The receipt is written by the adapter at exit, possibly just before the watcher's first
    // screen read; as long as endedAt >= launchedAt, a fast exit is still this launch's evidence.
    writeReceipt(NONCE, { endedAt: LAUNCHED_AT + 10 })
    const db = startWatcher({
      tail: [`${DOUBAO_ADAPTER_MARKER_OPEN}${NONCE}${DOUBAO_ADAPTER_EXIT_DETAIL}0)`, 'PS D:\\>'],
      dispatchId: 'ctx_watch_pane_12'
    })
    await sleep(600)
    expect(db.recordAttemptObservation).toHaveBeenCalledTimes(1)
  })
})
