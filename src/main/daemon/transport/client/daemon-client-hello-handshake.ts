import type { Socket } from 'node:net'
import { encodeNdjson, NDJSON_MAX_LINE_BYTES } from '#shared/json-stream/main-process-ndjson-framer'
import {
  BINARY_STREAM_FRAMING,
  type DaemonStreamFraming
} from '../framing/daemon-stream-binary-framing'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  DaemonConnectionError,
  DaemonHelloTimeoutError,
  decodeDaemonConnectionError
} from '../../protocol/daemon-connection-error'
import { DaemonProtocolError } from '../../protocol/daemon-errors'
import type {
  DaemonEndpointIdentity,
  HelloMessage,
  HelloResponse
} from '../../protocol/daemon-hello-protocol'
import { addNodePtyRecoveryHint } from '../../pty-subprocess/node-pty-error-hints'
import { startResponsiveDeadline } from './daemon-responsive-deadline'

export type DaemonHelloRequest = {
  socket: Socket
  token: string
  role: 'control' | 'stream' | 'tool-relay'
  /** `tool-relay` only: the held front connection this one answers. */
  frontConnectionId?: string
  timeoutMs: number
  protocolVersion: number
  clientId: string
  /** Ask a stream socket for binary PTY frames; the daemon's reply decides. */
  requestBinaryStream?: boolean
}

const REQUEST_BINARY_STREAM_BY_DEFAULT = process.env.ORCA_DAEMON_BINARY_STREAM !== '0'

export type DaemonClientOptions = {
  socketPath: string
  tokenPath: string
  protocolVersion?: number
  assertControlIdentity?: (identity: DaemonEndpointIdentity | null) => void
}

export type DaemonControlCapabilities = {
  readonly visibleProjectionSnapshots: boolean
  readonly numberedInput: boolean
  readonly inputFocusClaim: boolean
}

export type DaemonHelloOutcome = {
  identity: DaemonEndpointIdentity | null
  streamFraming: DaemonStreamFraming
  /** Null for a daemon that predates reporting it, whose emulators resize as xterm does. */
  resizeModel: string | null
  capabilities: DaemonControlCapabilities
  /** Preserve bytes after hello for the next reader, including partial binary frames. */
  remainder: Buffer
}

export function sendDaemonHello(request: DaemonHelloRequest): Promise<DaemonHelloOutcome> {
  const { socket, token, role, timeoutMs, protocolVersion, clientId } = request
  const requestBinaryStream =
    role === 'stream' && (request.requestBinaryStream ?? REQUEST_BINARY_STREAM_BY_DEFAULT)
  return new Promise((resolve, reject) => {
    const hello: HelloMessage = {
      type: 'hello',
      version: protocolVersion,
      token,
      clientId,
      role,
      ...(request.frontConnectionId !== undefined
        ? { frontConnectionId: request.frontConnectionId }
        : {}),
      ...(requestBinaryStream ? { streamFraming: BINARY_STREAM_FRAMING } : {}),
      ...(role === 'control' ? { windowsProviderRelay: true as const } : {})
    }

    const chunks: Buffer[] = []
    let bufferedBytes = 0
    let settled = false
    let cancelDeadline: (() => void) | null = null
    const cleanup = (): void => {
      cancelDeadline?.()
      cancelDeadline = null
      socket.removeListener('data', onData)
      socket.removeListener('error', onError)
      socket.removeListener('close', onClose)
    }
    const finish = (error?: Error, outcome?: DaemonHelloOutcome): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      if (error || !outcome) {
        reject(error ?? new DaemonProtocolError('Invalid hello response'))
        return
      }
      resolve(outcome)
    }
    const onData = (chunk: Buffer): void => {
      const newlineIdx = chunk.indexOf(0x0a)
      const lineBytes = bufferedBytes + (newlineIdx === -1 ? chunk.length : newlineIdx)
      if (lineBytes > NDJSON_MAX_LINE_BYTES) {
        finish(new DaemonProtocolError('Hello response exceeds maximum line size'))
        socket.destroy()
        return
      }
      if (newlineIdx === -1) {
        chunks.push(chunk)
        bufferedBytes = lineBytes
        return
      }

      // Pause before handing off so flowing data cannot drain before the next reader attaches.
      socket.pause()
      chunks.push(chunk.subarray(0, newlineIdx))
      const line = Buffer.concat(chunks, lineBytes).toString('utf8')
      const remainder = chunk.subarray(newlineIdx + 1)
      try {
        const response = JSON.parse(line) as HelloResponse
        if (response.ok) {
          const identity = parseDaemonEndpointIdentity(response.daemonIdentity)
          if (
            (protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION && identity === null) ||
            (response.daemonIdentity !== undefined && identity === null)
          ) {
            finish(new DaemonProtocolError('Invalid daemon identity'))
            return
          }
          const streamFraming =
            requestBinaryStream && response.streamFraming === BINARY_STREAM_FRAMING
              ? BINARY_STREAM_FRAMING
              : 'ndjson'
          const resizeModel =
            typeof response.resizeModel === 'string' && response.resizeModel.length > 0
              ? response.resizeModel
              : null
          finish(undefined, {
            identity,
            streamFraming,
            resizeModel,
            capabilities: {
              visibleProjectionSnapshots:
                role === 'control' && response.visibleProjectionSnapshots === true,
              numberedInput: role === 'control' && response.numberedInput === true,
              inputFocusClaim: role === 'control' && response.inputFocusClaim === true
            },
            remainder
          })
        } else {
          const message = response.error ?? 'Hello rejected'
          finish(
            decodeDaemonConnectionError(message, response.connectionErrorCode) ??
              new DaemonProtocolError(addNodePtyRecoveryHint(message))
          )
        }
      } catch {
        finish(new DaemonProtocolError('Invalid hello response'))
      }
    }
    const onError = (error: Error): void => finish(error)
    const onClose = (): void => finish(new DaemonConnectionError('closed_before_hello'))

    // An accepted socket can still be a hung daemon; bound the hello wait, but not by our own freezes.
    cancelDeadline = startResponsiveDeadline(timeoutMs, () => {
      finish(new DaemonHelloTimeoutError())
      socket.destroy()
    })
    socket.on('data', onData)
    socket.on('error', onError)
    socket.on('close', onClose)
    socket.write(encodeNdjson(hello))
  })
}

function parseDaemonEndpointIdentity(value: unknown): DaemonEndpointIdentity | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only optional unknown fields are projected after the object check; values are validated below.
  const identity = value as {
    pid?: unknown
    startedAtMs?: unknown
    launchNonce?: unknown
    entryPath?: unknown
    appVersion?: unknown
    runtime?: unknown
    spawnerExecPath?: unknown
    providerSpawn?: unknown
    providerRelay?: unknown
    providerRelayKeep?: unknown
    providerRelayAcks?: unknown
    providerRelayTypedDialogs?: unknown
    providerRelayUnendableCap?: unknown
    toolRelayFront?: unknown
    shellStartupPlan?: unknown
    retainedForChats?: unknown
    windowsReleasableHostJob?: unknown
    launchSocketPath?: unknown
    launchTokenPath?: unknown
  }
  if (
    !Number.isSafeInteger(identity.pid) ||
    (identity.pid as number) <= 0 ||
    typeof identity.startedAtMs !== 'number' ||
    !Number.isFinite(identity.startedAtMs) ||
    identity.startedAtMs <= 0 ||
    typeof identity.launchNonce !== 'string' ||
    identity.launchNonce.length === 0
  ) {
    return null
  }
  return {
    ...(identity.providerSpawn === true ? { providerSpawn: true as const } : {}),
    ...(identity.providerRelay === true ? { providerRelay: true as const } : {}),
    ...(identity.providerRelay === true && identity.providerRelayKeep === true
      ? { providerRelayKeep: true as const }
      : {}),
    ...(identity.providerRelayAcks === true ? { providerRelayAcks: true as const } : {}),
    ...(identity.providerRelay === true && identity.providerRelayTypedDialogs === true
      ? { providerRelayTypedDialogs: true as const }
      : {}),
    ...(identity.providerRelay === true && identity.providerRelayUnendableCap === true
      ? { providerRelayUnendableCap: true as const }
      : {}),
    ...(identity.toolRelayFront === true ? { toolRelayFront: true as const } : {}),
    ...(identity.shellStartupPlan === true ? { shellStartupPlan: true as const } : {}),
    ...(identity.retainedForChats === true ? { retainedForChats: true as const } : {}),
    ...(identity.windowsReleasableHostJob === true
      ? { windowsReleasableHostJob: true as const }
      : {}),
    ...(identity.runtime === 'bun' || identity.runtime === 'node'
      ? { runtime: identity.runtime }
      : {}),
    pid: identity.pid as number,
    startedAtMs: identity.startedAtMs,
    launchNonce: identity.launchNonce,
    ...(typeof identity.entryPath === 'string' && identity.entryPath.length > 0
      ? { entryPath: identity.entryPath }
      : {}),
    ...(typeof identity.appVersion === 'string' && identity.appVersion.length > 0
      ? { appVersion: identity.appVersion }
      : {}),
    ...(typeof identity.spawnerExecPath === 'string' && identity.spawnerExecPath.length > 0
      ? { spawnerExecPath: identity.spawnerExecPath }
      : {}),
    ...(typeof identity.launchSocketPath === 'string' && identity.launchSocketPath.length > 0
      ? { launchSocketPath: identity.launchSocketPath }
      : {}),
    ...(typeof identity.launchTokenPath === 'string' && identity.launchTokenPath.length > 0
      ? { launchTokenPath: identity.launchTokenPath }
      : {})
  }
}

export function sameDaemonIdentity(
  left: DaemonEndpointIdentity | null,
  right: DaemonEndpointIdentity | null
): boolean {
  return (
    (left === null && right === null) ||
    (left !== null &&
      right !== null &&
      left.pid === right.pid &&
      left.startedAtMs === right.startedAtMs &&
      left.launchNonce === right.launchNonce)
  )
}
