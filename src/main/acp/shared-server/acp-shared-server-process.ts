// Process spawn/exit utilities for a shared ACP server: spawn readiness, stderr redaction, and exit error shaping.
import { spawnProcess } from '@orca/process-host'
import { redactString, redactTextTail } from '../../../shared/observability/redactor'
import {
  spawnManagedProviderProcess,
  STDERR_TAIL_MAX_CHARS,
  type ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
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
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerProcess, SpawnAcpSharedServerProcess } from './acp-shared-server-types'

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
