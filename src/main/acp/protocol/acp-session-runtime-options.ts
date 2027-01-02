import {
  ACP_PROTOCOL_VERSION,
  type ClientCapabilities,
  type InitializeRequest
} from '../generated/acp-protocol.generated'
import { ORCA_ACP_CLIENT_INFO } from '../launch/acp-client-info'
import type { AcpPeerHandlers, AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpPeerOptions } from '../transport/acp-peer-limits'
import type { AcpPermissionHandler } from './acp-permission-requests'
import type { AcpPausedWork } from './acp-prompt-request'
import type { AcpAgentError } from '../transport/acp-errors'
import type {
  AcpHostedSessionDialect,
  AcpSessionHost
} from '../acp-dialects/acp-hosted-session-dialect'

export type AcpExtensionRequest = (method: string, params: unknown) => Promise<unknown>

/** Opt-in client capabilities advertised on `initialize`, including unstable RFD #1992 subagents. */
export type AcpClientCapabilities = Pick<ClientCapabilities, 'elicitation' | 'plan' | '_meta'> & {
  subagents?: { _meta?: Record<string, unknown> | null } | null
}

export type AcpSessionRuntimeOptions = {
  /** A typed busy refusal confirms this prompt never ran. */
  promptBusy?: (error: AcpAgentError) => boolean
  /** A person's Stop: keeps work the agent starts by itself from starting again, here or in a
   *  reopened session. Cancelling a turn does not reach it. */
  pauseOwnWork?: (request: AcpExtensionRequest, sessionId: string) => Promise<void>
  /** Set with `askFromNow`: calls back once the team blocks Full access, or at once if it does. */
  onFullAccessBlocked?: (run: () => void) => () => void
  askFromNow?: AcpHostedSessionDialect['askFromNow']
  /** Pauses the agent's own work so a refused prompt gets a turn. */
  makeRoomForPrompt?: (
    request: AcpExtensionRequest,
    sessionId: string,
    mayPause?: () => boolean
  ) => Promise<AcpPausedWork | undefined>
  /** Whether a prompt failed for want of a sign-in its error doesn't name. */
  promptSignedOut?: (
    error: AcpAgentError,
    request: AcpExtensionRequest,
    sessionId: string
  ) => Promise<boolean>
  /** A daemon keeps this agent, so its session goes on without this app. */
  sessionHandedOff?: () => boolean
  /** Calls back as the app starts to quit, while a daemon-kept agent can still hear; returns its
   *  unsubscribe. */
  beforeHandOff?: (run: () => void) => () => void
  /** The agent's sessions outlive its ACP process, so closing the connection closes its session. */
  closesSession?: true
  sessionHost?: AcpHostedSessionDialect['sessionHost']
  /** The authoritative session host changed (or became unknown); refresh host-bound caller checks. */
  onSessionHostChanged?: (host: AcpSessionHost | undefined) => Promise<void> | void
  /** Closes the session's host without the ACP process; resolves once that host no longer runs it. */
  endSessionHost?: (sessionId: string, host: AcpSessionHost | undefined) => Promise<void>
  /** A `-32000` error the agent sends for non-auth failures, kept as `AcpAgentError`. */
  nonAuthServerError?: (error: AcpAgentError) => boolean
  /** Allow overlapping `session/prompt` RPCs for agents that steer in place without `session/cancel`. */
  concurrentPrompts?: boolean
  clientInfo?: InitializeRequest['clientInfo']
  /** Opt-in because advertising forms or subagents changes agent behaviour. */
  clientCapabilities?: AcpClientCapabilities
  /** A namespaced steering RPC, for agents that advertise it without the ACP extension prefix. */
  steerMethod?: `${string}/session/steer`
  peer?: AcpPeerOptions
  onPermission?: AcpPermissionHandler
  /** After abort, handlers still reply or throw (-32800); close ends unanswered requests. */
  onRequest?: (method: string, params: unknown, context: AcpRequestContext) => unknown
  /** Delivered synchronously in arrival order with subscription events. */
  onExtensionNotification?: (method: string, params: unknown) => void
  onDiagnostic?: (message: string) => void
  onClose?: (error: Error) => void
  onOutputEnd?: AcpPeerHandlers['onOutputEnd']
  onOtherLine?: (line: string, cut?: boolean) => void
  /** Authentication answers, published synchronously as responses are accepted. */
  onAuthAnswered?: (signedIn: boolean) => void
}

export type AcpProtocolDialect = Pick<
  AcpSessionRuntimeOptions,
  | 'clientCapabilities'
  | 'promptBusy'
  | 'steerMethod'
  | 'makeRoomForPrompt'
  | 'pauseOwnWork'
  | 'promptSignedOut'
  | 'closesSession'
  | 'nonAuthServerError'
>

export function acpInitializeRequest(
  options: Pick<AcpSessionRuntimeOptions, 'clientInfo' | 'clientCapabilities'>
): InitializeRequest {
  return {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      ...options.clientCapabilities
    },
    // ACP leaves this optional, but some agents (Doubao) refuse a client that doesn't name itself.
    clientInfo: options.clientInfo ?? ORCA_ACP_CLIENT_INFO
  }
}
