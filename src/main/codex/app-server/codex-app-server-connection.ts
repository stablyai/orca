import type { ProviderProcessSpawner } from '../../provider-process/provider-process-spawn'
import { spawnProcess } from '@orca/process-host'
import { spawnManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { awaitProviderChildSpawn } from '../../provider-process/provider-child'
import { createClaudeChildTreeReaper } from '../../claude/child-process/claude-agent-sdk-exit-proof'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import * as exits from './codex-app-server-exit-error'
import { afterProviderOutputDrains } from '../../provider-process/provider-exit-output-drain'
import * as handshake from './codex-app-server-handshake'
import { CodexAppServerHandshakeExitUnprovenError } from './codex-app-server-handshake-exit-proof'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from './codex-app-server-session'
import { createCodexAppServerRecordDispatcher } from './codex-app-server-record-dispatch'
import { createCodexRecordReader } from './codex-agent-message-delta-merging'
import { withProviderRequestTimeout } from '../../provider-process/provider-request-timeout'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import * as admission from '../../provider-relay/provider-relay-route'
import type {
  CodexAppServerConnection,
  CodexAppServerRequestOptions,
  CodexAppServerConnectionHandlers,
  CodexAppServerExit
} from './codex-app-server-connection-types'
import {
  keptInitializeResult,
  openRelayedCodexAppServer,
  type CodexAppServerRelayAs
} from './codex-app-server-relay'
import { readCodexLaunchLoginKey } from './codex-launch-login'

// Structured chat needs a persistent transport for approvals and streamed turns.
export type CodexAppServerLaunch = ProviderProcessLaunch

export const DEFAULT_CODEX_REQUEST_TIMEOUT_MS = 30_000

/** Builds the transport so an owner can record its process before initialization. */
async function connectCodexAppServer(
  launch: CodexAppServerLaunch,
  handlers: CodexAppServerConnectionHandlers = {},
  spawnImpl: ProviderProcessSpawner,
  initialize: boolean,
  relayAs?: CodexAppServerRelayAs
): Promise<CodexAppServerConnection> {
  // Answers to this app's own requests pass a reattach's hold; everything else waits for the chat.
  let requestFloor = Number.POSITIVE_INFINITY
  // Started before the spawn: a later sign-in to the same home isn't this server's.
  const startLogin = initialize ? undefined : readCodexLaunchLoginKey(launch)
  const relayed = relayAs
    ? await openRelayedCodexAppServer(launch, { ...relayAs, login: startLogin }, () => requestFloor)
    : null
  const launchLogin = relayed?.reattached ? Promise.resolve(relayed.keptLogin ?? null) : startLogin
  const direct = () =>
    spawnManagedProviderProcess(launch, { spawnImpl, site: 'codex-app-server-teardown' })
  const admit = admission.directProviderSpawnAdmission()
  const managed =
    relayed?.managed ??
    (admit || launch.beforeSpawn
      ? await admission.spawnWithProviderAdmission(admit, direct, launch.beforeSpawn)
      : direct())
  if (launch.beforeSpawn) {
    delete launch.beforeSpawn
  }
  const { child } = managed
  const dedicatedWindows = process.platform === 'win32' && !handlers.sharedServer
  // The daemon reaps a relayed agent's group itself.
  const tree = relayed
    ? undefined
    : createClaudeChildTreeReaper(child, {
        site: 'codex-app-server-child-close',
        exited: () => managed.rootVerdict === 'exited',
        ...(dedicatedWindows
          ? { windowsRootExit: managed.exitPromise, captureBeforeEof: true }
          : {}),
        supervised: managed.supervised
      })
  const keptInitialize = relayed?.reattached === true ? keptInitializeResult(relayed.child) : null
  requestFloor = relayed?.child.attachResult?.maxClientRequestId ?? 0

  // A reattached agent already saw the last app's requests; new ids start above them.
  let nextRequestId = requestFloor + 1
  let closing = false
  let closesInFlight = 0
  let exitReported = false
  let endedBy: CodexAppServerExit['endedBy']
  // Several listeners can report one failure; preserve its first, specific cause.
  let terminalError: Error | null = null

  const buildExitError = (cause?: Error, protocolFailure?: boolean): Error =>
    exits.buildCodexAppServerExitError(managed, cause, protocolFailure)

  const dispatcher = createCodexAppServerRecordDispatcher({
    handlers,
    writeResponse,
    previousAppRequestsThrough: requestFloor,
    onProtocolFailure: (error) => failTransport(error, 'protocol')
  })

  function failTransport(error: Error, trigger: NonNullable<CodexAppServerExit['endedBy']>): void {
    handleUnexpectedEnd(error, trigger)
    void managed.close()
  }

  const skipOutputDrain = (trigger?: CodexAppServerExit['endedBy']): boolean =>
    trigger === 'protocol' ||
    endedBy === 'protocol' ||
    managed.processless ||
    relayed?.child.handedOff === true

  const reportExit = (): void => {
    if (managed.rootVerdict === 'exited' && !exitReported) {
      exitReported = true
      handlers.onExit?.(
        terminalError ?? buildExitError(),
        exits.codexAppServerExitFacts(managed, closing, endedBy)
      )
    }
  }

  // Pending calls and exit wait until stdout drains so output written just before exit is delivered.
  function handleUnexpectedEnd(cause?: Error, trigger?: CodexAppServerExit['endedBy']): void {
    const skipDrain = skipOutputDrain(trigger)
    if (!terminalError) {
      endedBy = closing || managed.rootVerdict === 'exited' ? undefined : trigger
      const error = buildExitError(cause, trigger === 'protocol')
      terminalError = error
      handlers.onClose?.(error)
      if (skipDrain) {
        dispatcher.failPending(error)
      } else {
        afterProviderOutputDrains(child.stdout, () => dispatcher.failPending(error), child)
      }
    }
    withLostProviderOutcome(terminalError, child)
    if (managed.rootVerdict === 'exited' && closesInFlight === 0 && !exitReported) {
      if (skipDrain) {
        reportExit()
      } else {
        afterProviderOutputDrains(child.stdout, () => closesInFlight === 0 && reportExit(), child)
      }
    }
  }

  child.on('error', (error) => handleUnexpectedEnd(error))
  managed.onExit(() => handleUnexpectedEnd())
  child.stdin.on('error', (error) => {
    // Broken pipes invalidate the transport; during close, fail calls without claiming root exit.
    if (closing) {
      dispatcher.failPending(error)
      return
    }
    failTransport(error, 'stdin')
  })

  const recordReader = createCodexRecordReader({
    stdout: child.stdout,
    onRecord: (parsed, line) => {
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        handlers.onUnhandledFrame?.('frame:invalid-json', line)
        return
      }
      dispatcher.dispatch(parsed as Record<string, unknown>)
    },
    onRejected: (rejected) => {
      if (rejected.kind === 'invalid-json') {
        handlers.onUnhandledFrame?.('frame:invalid-json', rejected.line)
      } else {
        dispatcher.rejectOversized(rejected)
      }
    },
    onFatal: (error) => failTransport(error, 'protocol')
  })

  function sendLine(payload: Record<string, unknown>): void {
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  function notify(method: string, params?: Record<string, unknown>): void {
    if (managed.rootVerdict === 'exited' || terminalError) {
      return
    }
    // The kept agent was initialized by the app that started it.
    if (handshake.observeCodexInitialized(method, keptInitialize, handlers.onInitialized)) {
      return
    }
    try {
      sendLine(params === undefined ? { method } : { method, params })
    } catch {
      // Fire-and-forget; the next request surfaces a dead child.
    }
  }

  function request(
    method: string,
    params?: Record<string, unknown>,
    options: CodexAppServerRequestOptions = {}
  ): Promise<unknown> {
    if (closing) {
      return Promise.reject(new Error(`codex app-server connection is closed (${method})`))
    }
    if (terminalError) {
      return Promise.reject(terminalError)
    }
    if (managed.rootVerdict === 'exited') {
      return Promise.reject(buildExitError())
    }
    if (keptInitialize !== null && method === 'initialize') {
      return Promise.resolve(keptInitialize)
    }
    const id = nextRequestId++
    options.onRequestId?.(id)
    const timeoutMs =
      options.timeoutMs === undefined ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS : options.timeoutMs
    return new Promise<unknown>((resolve, reject) => {
      // Null requests are bounded by their caller; timed requests belong to this call.
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              dispatcher.timeOutPending(id)
              reject(
                withProviderRequestTimeout(
                  new CodexAppServerTimeoutError(
                    `codex app-server ${method} exceeded ${timeoutMs}ms`
                  ),
                  { method, timeoutMs }
                )
              )
            }, timeoutMs)
      dispatcher.addPending(id, { method, resolve, reject, timer, onReply: options.onReply })
      try {
        sendLine(params === undefined ? { method, id } : { method, id, params })
      } catch (error) {
        dispatcher.deletePending(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** False when the turn that asked is already gone with the child. */
  function writeResponse(payload: Record<string, unknown>): boolean {
    const open = managed.rootVerdict !== 'exited' && !terminalError && child.stdin.writable
    try {
      if (open) {
        sendLine(payload)
      }
      return open
    } catch {
      return false
    }
  }

  function close(): Promise<boolean> {
    if (!closing) {
      handlers.onClose?.(terminalError ?? new Error('codex app-server connection closed'))
    }
    closing ||= managed.rootVerdict !== 'exited'
    closesInFlight += 1
    return managed
      .close(tree)
      .then(async (result) => {
        if (result.root === 'exited') {
          if (!skipOutputDrain()) {
            await new Promise<void>((resolve) =>
              afterProviderOutputDrains(child.stdout, resolve, child)
            )
          }
          reportExit()
        }
        dispatcher.failPending(new Error('codex app-server connection closed'))
        return result.root === 'exited' || result.killDelivered === true
      })
      .finally(() => {
        closesInFlight -= 1
        if (managed.rootVerdict === 'exited') {
          handleUnexpectedEnd()
        }
      })
  }

  const connection: CodexAppServerConnection = {
    get pid() {
      return child.pid
    },
    get watcherPid() {
      return child.watcherPid
    },
    get closed() {
      return closing || managed.rootVerdict === 'exited' || terminalError !== null
    },
    get exitError() {
      return terminalError
    },
    get processTreeUnproven() {
      const result = connection.closeResult
      return result?.root === 'exited' && result.tree !== 'exited'
    },
    get closeResult() {
      const result = managed.lastCloseResult
      return result && managed.rootVerdict === 'exited'
        ? { ...result, root: 'exited' as const }
        : result
    },
    request,
    notify,
    respond: (id, result) => writeResponse({ id, result }),
    respondWithError: (id, code, message) => writeResponse({ id, error: { code, message } }),
    pauseReading: recordReader.pause,
    resumeReading: recordReader.resume,
    close,
    ...(dedicatedWindows
      ? {
          captureBeforeDelete: () =>
            relayed ? relayed.child.captureBeforeDelete() : tree!.capture()
        }
      : {}),
    ...(launchLogin ? { launchLogin } : {}),
    ...(relayed ? { relay: relayed.connectionRelay } : {})
  }

  let handshaking = false
  try {
    await awaitProviderChildSpawn(child)
    if (child.pid !== undefined) {
      await handlers.onSpawned?.(child.pid)
    } else if (process.platform === 'win32' && !child.ready) {
      // Windows skips the POSIX supervisor. Node reports a raw spawn failure on nextTick.
      await new Promise<void>((resolve) => process.nextTick(resolve))
      throw terminalError ?? buildExitError()
    } else if (terminalError) {
      throw terminalError
    }
    if (initialize) {
      handshaking = true
      // Direct opens cannot expose the connection for cancellation until initialization finishes.
      await handshake.initializeCodexAppServerConnection(connection, 15_000)
    }
  } catch (error) {
    if ((await close()) !== true) {
      throw new CodexAppServerHandshakeExitUnprovenError(connection, error)
    }
    throw !handshaking ||
      error instanceof CodexAppServerUnsupportedError ||
      error instanceof CodexAppServerTimeoutError
      ? error
      : buildExitError(error instanceof Error ? error : new Error(String(error)))
  }
  return connection
}

/** Publishes the transport after its process identity is recorded, before initialization. */
export function spawnCodexAppServerConnection(
  launch: CodexAppServerLaunch,
  handlers: CodexAppServerConnectionHandlers = {},
  spawnImpl: ProviderProcessSpawner = spawnProcess
): Promise<CodexAppServerConnection> {
  return connectCodexAppServer(launch, handlers, spawnImpl, false)
}

/** An app-server run under the terminal daemon where it can, so it outlives a restart. */
export function spawnRelayedCodexAppServerConnection(
  relayAs: CodexAppServerRelayAs
): typeof spawnCodexAppServerConnection {
  return (launch, handlers = {}, spawnImpl = spawnProcess) =>
    connectCodexAppServer(launch, handlers, spawnImpl, false, relayAs)
}

export function openCodexAppServerConnection(
  launch: CodexAppServerLaunch,
  handlers: CodexAppServerConnectionHandlers = {},
  spawnImpl: ProviderProcessSpawner = spawnProcess
): Promise<CodexAppServerConnection> {
  return connectCodexAppServer(launch, handlers, spawnImpl, true)
}
