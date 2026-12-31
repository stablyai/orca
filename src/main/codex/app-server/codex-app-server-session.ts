import { onHostShutdown } from '../../host/host-shutdown-state'
import { spawnManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { awaitProviderChildSpawn } from '../../provider-process/provider-child'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { providerStderrDetail } from '../../provider-process/provider-stderr-tail'
import { processEnvWithoutAgentSession } from '#shared/agent-launch/startup/parent-agent-session-env'
import { stderrIndicatesMissingAppServer } from './codex-app-server-capability-signal'
import {
  CodexAppServerUnsupportedError,
  CodexAppServerTimeoutError,
  toCodexAppServerResponseError
} from './codex-app-server-request-error'
export {
  CodexAppServerUnsupportedError,
  CodexAppServerTimeoutError,
  isCodexAppServerUnsupportedError,
  isCodexMethodNotFoundError
} from './codex-app-server-request-error'
import { withCliRuntimeOnPath } from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  killCodexAppServerProcessTree,
  spawnCodexAppServerProcess,
  type CodexAppServerSpawn
} from './codex-app-server-process-tree-kill'
import { createProviderRecordReader } from '../../provider-process/provider-record-reader'
import { oversizedLineError } from './codex-app-server-frame-size-error'
import { withHiddenProbeCwdRecovery } from '../../lib/hidden-probe-cwd'

export type CodexAppServerInvocation = {
  command: string
  args: string[]
  cwd?: string
  /** Pair the CLI with its Node runtime. Read-only probes can supply asynchronous pairing. */
  cliPath: string | null | ((env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv>)
  /** Overlay applied on top of the inherited environment (e.g. CODEX_HOME). */
  env?: Record<string, string>
  /** Keys stripped after the overlay, e.g. CODEX_HOME when targeting the real ~/.codex. */
  envToDelete?: readonly string[]
  timeoutMs: number | null
  signal?: AbortSignal
  experimentalApi?: boolean
  /** Kill unsupervised plugin trees before stdin EOF; root exit leaves children behind and blocks tree killing. */
  treeKillOnFinish?: boolean
  allowHost?: boolean
  /** Server notifications (no id), e.g. skills/changed; server requests are not delivered. */
  onNotification?: (method: string, params?: unknown) => void
}

type JsonRpcResponse = {
  id?: number
  method?: unknown
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

export type CodexAppServerRpc = {
  signal?: AbortSignal
  readonly initializeResult?: unknown
  /** Per-call deadline within the session deadline; absent/null uses only the session deadline. */
  request: (
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number | null }
  ) => Promise<unknown>
  notify: (method: string, params?: Record<string, unknown>) => void
}

const CODEX_APP_SERVER_KILL_SITE = 'codex-app-server-session'

/** Runs a bounded JSONL session; the POSIX supervisor also stops its group if Orca dies. */
export async function runCodexAppServerSession<T>(
  invocation: CodexAppServerInvocation,
  body: (rpc: CodexAppServerRpc) => Promise<T>,
  spawnImpl: CodexAppServerSpawn = spawnCodexAppServerProcess
): Promise<T> {
  let bodyStarted = false
  return withHiddenProbeCwdRecovery(
    invocation.cwd,
    (cwd) =>
      runCodexAppServerSessionOnce(
        cwd === invocation.cwd ? invocation : { ...invocation, cwd },
        (rpc) => {
          bodyStarted = true
          return body(rpc)
        },
        spawnImpl
      ),
    { signal: invocation.signal, canRetry: () => !bodyStarted }
  )
}

async function runCodexAppServerSessionOnce<T>(
  invocation: CodexAppServerInvocation,
  body: (rpc: CodexAppServerRpc) => Promise<T>,
  spawnImpl: CodexAppServerSpawn
): Promise<T> {
  invocation.signal?.throwIfAborted()
  // Strip CODEX_HOME after the overlay so default-home grants target the real ~/.codex.
  const childEnv = resolveProviderChildEnv(invocation, processEnvWithoutAgentSession())
  const pairedEnv =
    typeof invocation.cliPath === 'function'
      ? await invocation.cliPath(childEnv)
      : (invocation.cliPath && withCliRuntimeOnPath(invocation.cliPath, childEnv)) || childEnv
  invocation.signal?.throwIfAborted()
  const managed = spawnManagedProviderProcess(
    { command: invocation.command, args: invocation.args, cwd: invocation.cwd },
    {
      site: CODEX_APP_SERVER_KILL_SITE,
      inheritedEnv: pairedEnv,
      allowHost: invocation.allowHost ?? spawnImpl === spawnCodexAppServerProcess,
      spawnImpl: (spec) =>
        spawnImpl(spec.program, [...(spec.args ?? [])], {
          env: spec.env,
          cwd: spec.cwd,
          // Preserve the bootstrap's ownership, gate and exec-status pipes.
          stdio: spec.stdio ?? ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          ...(spec.detached ? { detached: true } : {})
        })
    }
  )
  const { child } = managed

  const lifetime = new AbortController()
  let exited = false
  let nextRequestId = 1
  let timedOut = false
  const pending = new Map<
    number,
    { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void }
  >()

  managed.onExit(() => {
    exited = true
  })
  // Spawn failures emit error without exit; reject requests that would otherwise hang.
  let spawnError: Error | null = null
  child.on('error', (error: Error) => {
    spawnError = withProviderSpawnAbsence(error, managed.spawnAbsence)
    exited = true
    failPending(spawnError)
  })
  // close guarantees complete stderr for classifying missing-subcommand versus transient failure.
  child.on('close', () => {
    failPending(buildEarlyExitError())
    lifetime.abort()
  })
  // During initialize, stdin can break just before the spawn error or final stderr arrives.
  let pipeTimer: ReturnType<typeof setTimeout> | undefined
  const onStartupPipeError = (error: Error): void => {
    pipeTimer ??= setTimeout(() => failPending(error), 1_000)
  }
  child.stdin.on('error', onStartupPipeError)

  createProviderRecordReader({
    stdout: child.stdout,
    onRecord: (parsed) => {
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return
      }
      const message = parsed as JsonRpcResponse
      if (typeof message.id !== 'number') {
        if (typeof message.method === 'string') {
          invocation.onNotification?.(message.method, message.params)
        }
        return
      }
      const waiter = pending.get(message.id)
      if (waiter) {
        pending.delete(message.id)
        waiter.resolve(message)
      }
    },
    onRejected: (rejected) => {
      if (rejected.kind === 'line-too-long') {
        failPending(oversizedLineError(rejected))
      }
    },
    onFatal: failPending
  })

  function failPending(error: Error): void {
    for (const waiter of pending.values()) {
      waiter.reject(error)
    }
    pending.clear()
  }

  let rejectDeadline: (error: Error) => void = () => {}
  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject
  })
  function endSession(error: Error): void {
    lifetime.abort(error)
    timedOut = true
    // A supervised child is stopped by the finally below, which this rejection runs at once.
    if (!managed.supervised) {
      killCodexAppServerProcessTree(child)
    }
    failPending(error)
    rejectDeadline(error)
  }
  let deadline: ReturnType<typeof setTimeout> | undefined
  let finished = false
  let unsubscribeShutdown = (): void => {}
  const onAbort = (): void => endSession(new Error('codex app-server session stopped'))
  if (invocation.signal?.aborted) {
    onAbort()
  } else {
    invocation.signal?.addEventListener('abort', onAbort, { once: true })
    unsubscribeShutdown = onHostShutdown(onAbort)
  }
  const armDeadline = (): void => {
    if (finished || timedOut || exited || invocation.timeoutMs === null || deadline !== undefined) {
      return
    }
    deadline = setTimeout(
      () =>
        endSession(
          new CodexAppServerTimeoutError(
            `codex app-server session exceeded ${invocation.timeoutMs}ms (${invocation.command})`
          )
        ),
      invocation.timeoutMs
    )
  }
  if (child.pid === undefined && child.ready) {
    void awaitProviderChildSpawn(child).then(armDeadline)
  } else {
    armDeadline()
  }

  function sendLine(payload: Record<string, unknown>): void {
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  function notify(method: string, params?: Record<string, unknown>): void {
    try {
      // JSON.stringify leaves out undefined params.
      sendLine({ method, params })
    } catch {
      // Notifications are fire-and-forget; a dead child fails the next request.
    }
  }

  async function requestRpc(
    method: string,
    params?: Record<string, unknown>,
    options: { timeoutMs?: number | null } = {}
  ): Promise<unknown> {
    if (spawnError) {
      throw spawnError
    }
    if (timedOut) {
      throw new CodexAppServerTimeoutError('codex app-server session already timed out')
    }
    if (exited) {
      throw buildEarlyExitError()
    }
    const id = nextRequestId++
    let requestTimer: ReturnType<typeof setTimeout> | undefined
    const response = await new Promise<JsonRpcResponse>((resolve, reject) => {
      pending.set(id, { resolve, reject })
      const { timeoutMs } = options
      if (typeof timeoutMs === 'number') {
        requestTimer = setTimeout(() => {
          pending.delete(id)
          reject(
            new CodexAppServerTimeoutError(`codex app-server ${method} exceeded ${timeoutMs}ms`)
          )
        }, timeoutMs)
      }
      try {
        sendLine({ method, id, params })
      } catch (error) {
        pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }).finally(() => clearTimeout(requestTimer))
    if (response.error) {
      throw toCodexAppServerResponseError(method, response.error)
    }
    return response.result
  }

  function stderrDetail(): string {
    return providerStderrDetail(managed.stderrTail())
  }

  function buildEarlyExitError(): Error {
    if (spawnError) {
      return spawnError
    }
    if (stderrIndicatesMissingAppServer(managed.stderrTail())) {
      return new CodexAppServerUnsupportedError(
        `codex CLI does not support the app-server subcommand: ${stderrDetail()}`
      )
    }
    return withLostProviderOutcome(
      new Error(
        `codex app-server exited before completing the session${managed.stderrTail() ? `: ${stderrDetail()}` : ''}`
      ),
      child
    )
  }

  try {
    const session = async (): Promise<T> => {
      const initializeResult = await requestRpc('initialize', {
        clientInfo: { name: 'orca_desktop', title: 'Orca', version: '0.0.0' },
        ...(invocation.experimentalApi ? { capabilities: { experimentalApi: true } } : {})
      }).finally(() => {
        clearTimeout(pipeTimer)
        child.stdin.off('error', onStartupPipeError).on('error', failPending)
      })
      notify('initialized')
      return body({ request: requestRpc, notify, signal: lifetime.signal, initializeResult })
    }
    // Killing the child cannot settle a callback awaiting unrelated work; race the whole callback.
    return await Promise.race([session(), deadlinePromise])
  } catch (error) {
    if (
      error instanceof Error &&
      !(error instanceof CodexAppServerUnsupportedError) &&
      !(error instanceof CodexAppServerTimeoutError) &&
      stderrIndicatesMissingAppServer(managed.stderrTail())
    ) {
      throw new CodexAppServerUnsupportedError(
        `codex CLI does not support the app-server subcommand: ${stderrDetail()}`
      )
    }
    throw error
  } finally {
    finished = true
    clearTimeout(deadline)
    unsubscribeShutdown()
    invocation.signal?.removeEventListener('abort', onAbort)
    lifetime.abort()
    // A session past its deadline is wedged; its stdin end would only add a grace.
    if (timedOut && managed.supervised && !exited) {
      try {
        child.stdin.end()
      } catch {
        // A destroyed stdin still leaves the SIGTERM and the close below.
      }
      child.kill('SIGTERM')
    }
    if (invocation.treeKillOnFinish && !managed.supervised && !exited) {
      await managed.terminateTree()
    }
    // Ends stdin, gives a supervisor its full stop time (a direct child 1.5 s), then the tree.
    await managed.close()
  }
}
