// A fake terminal HOST whose pane really spawns the Doubao worker launch: the fake only replaces
// the PTY transport around a real production adapter process (node doubao-worker-adapter.mjs →
// fake-doubao-cli.mjs), the same division the daemon tests use. The PowerShell typed-delivery
// staging below that launch is covered byte-exact by the shared-layer suite
// (doubao-env-carrier-worker.integration.test.ts); this fixture starts from the same production
// plan output — the adapter command and its carrier env — so the state chain above (readiness
// wait, process facts, settlement) runs against a really-spawned, really-streaming worker pane.
//
// What the fake implements honestly:
//   - tui-idle: satisfied when the pane has printed and then stayed quiet for the real
//     TUI_IDLE_QUIESCENCE_MS (real idle policy constant, no dialog classification — the fake panes
//     print only the adapter's own output, which contains no startup dialogs). NOTE: production
//     readiness for env-carrier agents (doubao) no longer waits on tui-idle — it probes the
//     launch PTY's liveness via getPtyLivenessVerdict above — so this lane only serves other
//     agents' paths exercised against this fake.
//   - exit: resolved from the real child's exit; a tui-idle wait returns status 'exited' with the
//     real exit code, exactly the evidence production readiness failure paths consume
//   - recent output: the real stdout the adapter produced (tail-capped like a pane buffer)
//   - foreground: always 'unknown' — the fake pane has no shell integration to prove it, so
//     failOnLaunchedAgentExit stays passive and exits surface through waitForTerminal, the same
//     division production makes for panes without shell integration
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RuntimeTerminalWait } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { TUI_IDLE_QUIESCENCE_MS } from '../../../../../../terminal/wait/terminal-idle-policy'
import { launchWorkerProcess, type WorkerProcess, type ExitInfo } from '../../../../../../../../shared/agent-launch/startup/doubao-worker-test-harness'

const OUTPUT_BUFFER_CHARS = 16_000
const POLL_MS = 100

export type DoubaoWorkerTerminalFixture = {
  handle: string
  ptyId: string
  incarnationId: string
  worker: WorkerProcess
  runtime: OrcaRuntimeService
  dispose: () => Promise<void>
}

export function launchDoubaoWorkerTerminalFixture(args: {
  adapterPath: string
  /** The production plan's carrier env (ORCA_DOUBAO_CLI / ORCA_DOUBAO_PREFILL) plus fixture env. */
  env: Record<string, string>
  cwd: string
  recordDir: string
  handle?: string
}): DoubaoWorkerTerminalFixture {
  const handle = args.handle ?? 'term_doubao_fixture'
  const ptyId = `pty-doubao-fixture-${process.pid}-${Math.floor(performance.now())}`
  const incarnationId = `pty-live:${crypto.randomUUID()}`
  const worker = launchWorkerProcess({
    command: [process.execPath, args.adapterPath],
    env: args.env,
    cwd: args.cwd,
    recordDir: args.recordDir
  })
  const chunks: string[] = []
  const subscribers = new Set<(chunk: string) => void>()
  let emittedChars = 0
  let lastActivityAt = Date.now()
  let exit: ExitInfo | { spawnError: string } | null = null
  // A spawn rejection must not surface as an unhandled rejection (an unobserved one crashes the
  // host): keep the error beside a fulfilled exit, and let waitForTerminal reject with it, the
  // same path the runtime's exit wait takes for a failed launch.
  let spawnError: Error | null = null
  void worker.exited.then(
    (info) => {
      exit = info
      lastActivityAt = Date.now()
    },
    (error: unknown) => {
      spawnError = error instanceof Error ? error : new Error(String(error))
      lastActivityAt = Date.now()
    }
  )
  // The fake PTY feeder: the real host pushes chunks; the fake polls the captured stream and
  // delivers every new delta to subscribers, exactly the bytes the adapter printed.
  const feeder = setInterval(() => {
    const all = worker.stdoutText()
    if (all.length > emittedChars) {
      const delta = all.slice(emittedChars)
      emittedChars = all.length
      lastActivityAt = Date.now()
      chunks.push(delta)
      for (const subscriber of subscribers) {
        subscriber(delta)
      }
    }
  }, POLL_MS)
  const recentOutput = (): string => chunks.join('').slice(-OUTPUT_BUFFER_CHARS)
  const exitedCause = (): { kind: 'exited'; exitCode: number } | null => {
    if (!exit || 'spawnError' in exit) {
      return null
    }
    return { kind: 'exited', exitCode: exit.code }
  }
  const runtime = {
    getRuntimeId: () => 'runtime-fixture',
    // Production readiness for env-carrier agents probes the launch PTY's liveness directly
    // (wait-for-carried-launch.ts); the fake reports the real child's state, the same evidence
    // division the daemon host makes (owning-host evidence proves exit, else live).
    getPtyLivenessVerdict: (id: string) => {
      if (id !== ptyId) {
        return { status: 'unverifiable', reason: 'no such PTY in the fixture host' }
      }
      if (exit && !('spawnError' in exit)) {
        return { status: 'exited', cause: exitedCause() ?? undefined }
      }
      if (exit && 'spawnError' in exit) {
        return { status: 'unverifiable', reason: exit.spawnError }
      }
      // A rejected spawn leaves `exit` null, but the launch never happened: reporting 'live'
      // would let readiness accept a process that does not exist. Keep it unverifiable so the
      // caller falls back to the exit wait (which rejects with this same error) or its deadline.
      if (spawnError) {
        return { status: 'unverifiable', reason: spawnError.message }
      }
      return { status: 'live', ptyIds: [ptyId] }
    },
    getTerminalPtyIdForHandle: (h: string) => (h === handle ? ptyId : null),
    getTerminalPaneKey: (h: string) => (h === handle ? 'tab_fixture:leaf' : null),
    subscribeToTerminalData: (id: string, onChunk: (chunk: string) => void) => {
      if (id !== ptyId) {
        return () => {}
      }
      subscribers.add(onChunk)
      return () => {
        subscribers.delete(onChunk)
      }
    },
    readRecentTerminalOutput: (id: string) => (id === ptyId ? recentOutput() : ''),
    readLaunchedAgentForeground: async () => 'unknown',
    notifyMessageArrived: () => {},
    waitForTerminal: (
      h: string,
      options: { condition: string; timeoutMs?: number; signal?: AbortSignal }
    ): Promise<RuntimeTerminalWait> => {
      if (h !== handle) {
        return Promise.reject(new Error('terminal handle is not open'))
      }
      const deadline = Date.now() + (options.timeoutMs ?? 10_000)
      if (options.condition === 'exit') {
        // Production wait() rejects Error('timeout') when the exit wait outlives its budget.
        return new Promise<RuntimeTerminalWait>((resolveWait, rejectWait) => {
          const onAbort = (): void => {
            clearTimeout(timer)
            options.signal?.removeEventListener('abort', onAbort)
            rejectWait(new Error('request_aborted'))
          }
          const timer = setTimeout(() => {
            options.signal?.removeEventListener('abort', onAbort)
            rejectWait(new Error('timeout'))
          }, Math.max(0, deadline - Date.now()))
          options.signal?.addEventListener('abort', onAbort, { once: true })
          if (spawnError) {
            clearTimeout(timer)
            rejectWait(spawnError)
            return
          }
          worker.exited.then(
            (info) => {
              clearTimeout(timer)
              options.signal?.removeEventListener('abort', onAbort)
              resolveWait({
                handle,
                condition: 'exit',
                satisfied: true,
                status: 'exited' as const,
                exitCode: 'spawnError' in info ? null : info.code,
                exitCause: exitedCause() ?? undefined
              })
            },
            (error: unknown) => {
              clearTimeout(timer)
              options.signal?.removeEventListener('abort', onAbort)
              rejectWait(error instanceof Error ? error : new Error(String(error)))
            }
          )
        })
      }
      return new Promise<RuntimeTerminalWait>((resolveWait, rejectWait) => {
        const onAbort = (): void => {
          clearInterval(tick)
          options.signal?.removeEventListener('abort', onAbort)
          rejectWait(new Error('timeout'))
        }
        const tick = setInterval(() => {
          if (options.signal?.aborted) {
            onAbort()
            return
          }
          const cause = exitedCause()
          if (cause) {
            clearInterval(tick)
            options.signal?.removeEventListener('abort', onAbort)
            resolveWait({
              handle,
              condition: 'tui-idle',
              satisfied: false,
              status: 'exited',
              exitCode: cause.exitCode,
              exitCause: cause
            })
            return
          }
          const quietFor = Date.now() - lastActivityAt
          if (emittedChars > 0 && quietFor >= TUI_IDLE_QUIESCENCE_MS && Date.now() < deadline) {
            clearInterval(tick)
            options.signal?.removeEventListener('abort', onAbort)
            resolveWait({
              handle,
              condition: 'tui-idle',
              satisfied: true,
              status: 'running',
              exitCode: null
            })
            return
          }
          if (Date.now() >= deadline) {
            clearInterval(tick)
            options.signal?.removeEventListener('abort', onAbort)
            rejectWait(new Error('timeout'))
          }
        }, POLL_MS)
        options.signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
    waitForFreshWorkerComposer: () =>
      Promise.reject(new Error('fixture runtime has no composer marker lane'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start wait reads only the terminal methods faked above; everything else stays unimplemented.
  } as unknown as OrcaRuntimeService
  return {
    handle,
    ptyId,
    incarnationId,
    worker,
    runtime,
    dispose: async () => {
      clearInterval(feeder)
      await worker.dispose()
    }
  }
}
