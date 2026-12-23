// Process spawn/exit utilities for a shared ACP server: spawn readiness, stderr redaction, and exit error shaping.
import { createHash } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { unixSocketPathFits } from '../../../shared/network/unix-socket-path-limit'
import { redactString, redactTextTail } from '../../../shared/observability/redactor'
import {
  spawnManagedProviderProcess,
  STDERR_TAIL_MAX_CHARS,
  type ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { disposeAcpUnpooledLoginTracker } from '../session/start/acp-unpooled-login-tracker'
import {
  ACP_PROTOCOL_VERSION,
  AuthenticateResponseSchema,
  InitializeResponseSchema,
  type AuthenticateResponse,
  type ClientCapabilities,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse
} from '../generated/acp-protocol.generated'
import { callAcpSession } from '../protocol/acp-session-call'
import { AcpAgentExitedError, AcpConnectionClosedError, AcpRpcError } from '../transport/acp-errors'
import {
  PROVIDER_EXIT_OUTPUT_DRAIN_MS,
  afterProviderOutputDrains
} from '../../provider-process/provider-exit-output-drain'
import { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import { resolveAcpPeerOptions } from '../transport/acp-peer-limits'
import type { AcpSharedServerProcess, SpawnAcpSharedServerProcess } from './acp-shared-server-types'
import type { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'

export function startSharedServerProcess(
  launch: ProviderProcessLaunch,
  spawnImpl?: SpawnAcpSharedServerProcess
): AcpSharedServerProcess {
  return (
    spawnImpl?.(launch) ??
    spawnManagedProviderProcess(launch, {
      spawnImpl: spawnProcess,
      site: 'acp-shared-server-teardown',
      // A shared server must prove real root exit so retries and account switches never overlap.
      acceptClose: (result) => result.root === 'exited'
    })
  )
}

export function createSharedServerPeer(input: {
  child: AcpSharedServerProcess['child']
  router: AcpSharedServerSessionRouter
  onDiagnostic?: (message: string) => void
  onOutputEndTimer: (timer: ReturnType<typeof setTimeout>) => void
  onClose: (err: Error) => void
  onProcessError: (err: Error) => void
}): AcpJsonRpcPeer {
  const peer = new AcpJsonRpcPeer(
    input.child.stdout,
    input.child.stdin,
    {
      onRequest: (method, params, context) => input.router.routeRequest(method, params, context),
      onNotification: (method, params) => input.router.routeNotification(method, params),
      onDiagnostic: input.onDiagnostic,
      onOutputEnd: (_err, finish) => {
        const timer = setTimeout(finish, PROVIDER_EXIT_OUTPUT_DRAIN_MS)
        timer.unref()
        input.onOutputEndTimer(timer)
      },
      onClose: input.onClose
    },
    resolveAcpPeerOptions({ closeOnInputEnd: false })
  )
  input.child.on('error', (err) => {
    input.onProcessError(err)
    peer.close(err)
  })
  input.child.stderr.on('error', (err) => peer.close(err))
  return peer
}

export { afterProviderOutputDrains }

export function awaitSharedServerSpawn(child: AcpSharedServerProcess['child']): Promise<void> {
  return new Promise((resolve) => {
    if (child.pid !== undefined) {
      resolve()
      return
    }
    const done = (): void => {
      child.removeListener('spawn', done)
      child.removeListener('error', done)
      resolve()
    }
    child.once('spawn', done)
    child.once('error', done)
  })
}

export function redactSharedServerStderr(managed: AcpSharedServerProcess): string {
  const tail = managed.stderrTail()
  return (tail.length < STDERR_TAIL_MAX_CHARS ? redactString(tail) : redactTextTail(tail)).trim()
}

export function sharedServerExitError(input: {
  managed: AcpSharedServerProcess
  command: string
  existingError: Error | undefined
  expected: boolean
  exit: ProviderProcessExit
}): Error {
  const stderr = redactSharedServerStderr(input.managed)
  const detail = stderr || `${input.command} exited`
  const err = withProviderSpawnAbsence(
    input.existingError ??
      (input.expected
        ? new AcpConnectionClosedError(detail)
        : new AcpAgentExitedError(detail, stderr)),
    input.managed.spawnAbsence
  )
  withLostProviderOutcome(err, input.exit)
  return err
}

export function notifySharedServerExitListeners(listeners: Set<() => void>): void {
  const snapshot = Array.from(listeners)
  listeners.clear()
  for (const listener of snapshot) {
    try {
      listener()
    } catch {
      /* Exit listeners cannot break cleanup. */
    }
  }
}

export async function initializeSharedServerPeer(
  peer: AcpJsonRpcPeer,
  config: { clientCapabilities?: ClientCapabilities; clientInfo?: Implementation },
  timeoutMs: number
): Promise<InitializeResponse> {
  const response = await callAcpSession(
    peer,
    'initialize',
    {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        ...config.clientCapabilities
      },
      ...(config.clientInfo === undefined ? {} : { clientInfo: config.clientInfo })
    } satisfies InitializeRequest,
    InitializeResponseSchema,
    undefined,
    undefined,
    timeoutMs
  )
  if (response.protocolVersion !== ACP_PROTOCOL_VERSION) {
    const err = new AcpRpcError(
      -32602,
      `Unsupported ACP protocol version: ${response.protocolVersion}`
    )
    peer.close(err)
    throw err
  }
  return response
}

export function authenticateSharedServerPeer(
  peer: AcpJsonRpcPeer,
  methodId: string,
  timeoutMs: number
): Promise<AuthenticateResponse> {
  return callAcpSession(
    peer,
    'authenticate',
    { methodId },
    AuthenticateResponseSchema,
    undefined,
    undefined,
    timeoutMs
  )
}

const SOCKET_UNDER_RUN_FOLDER = `/run-XXXXXX/${'x'.repeat(56)}`

export async function resolveSharedServerTempRoot(
  dataRoot: string,
  hashLength = 8
): Promise<string> {
  const uid = process.getuid?.()
  const os = process.platform === 'darwin' ? 'darwin' : 'linux'
  if (uid === undefined || unixSocketPathFits(dataRoot + SOCKET_UNDER_RUN_FOLDER, os)) {
    return dataRoot
  }
  const owner = `/tmp/oacp-${uid}`
  try {
    await mkdir(owner, { recursive: true, mode: 0o700 })
    const info = await lstat(owner)
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== uid ||
      (info.mode & 0o077) !== 0
    ) {
      return dataRoot
    }
    return join(owner, createHash('sha256').update(dataRoot).digest('hex').slice(0, hashLength))
  } catch {
    return dataRoot
  }
}

/** Races `promise` against `signal` abort and always detaches the abort listener. */
export function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.reject(new AcpConnectionClosedError('ACP shared server open aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new AcpConnectionClosedError('ACP shared server open aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Closes adapter children/tasks first, then shuts down any shared ACP servers cleanly. */
export async function closeAdapterWithSharedServers(
  children: {
    endings: { clear(): void }
    sessions: { size: number }
    starts: { failedSessionIds(): string[] }
    closeAll(tasks: (Promise<boolean | void> | undefined)[]): Promise<void>
  },
  tasks: (Promise<boolean | void> | undefined)[],
  sharedServers: { closeAll(): Promise<boolean> } | undefined
): Promise<void> {
  children.endings.clear()
  disposeAcpUnpooledLoginTracker(children)
  // Track task failures independently so a proven shared-server exit never masks an unproven task.
  let taskFailed = false
  const trackedTasks = tasks.map((task) =>
    task?.then((result) => {
      if (result === false) {
        taskFailed = true
      }
      return result
    })
  )
  let primaryError: unknown
  try {
    await children.closeAll(trackedTasks)
  } catch (error) {
    primaryError = error
  }
  if (sharedServers) {
    const stopped = await sharedServers.closeAll()
    if (
      stopped &&
      !taskFailed &&
      primaryError instanceof Error &&
      primaryError.message === 'an ACP agent child could not be proven stopped' &&
      children.sessions.size === 0 &&
      children.starts.failedSessionIds().length === 0
    ) {
      primaryError = undefined
    }
    if (!stopped && primaryError === undefined) {
      primaryError = new Error('a shared ACP server could not be proven stopped')
    }
  }
  if (primaryError !== undefined) {
    throw primaryError
  }
}
