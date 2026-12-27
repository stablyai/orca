import {
  ACP_PROTOCOL_VERSION,
  type ClientCapabilities,
  type InitializeRequest
} from '../generated/acp-protocol.generated'
import type { AcpPeerHandlers, AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpPeerOptions } from '../transport/acp-peer-limits'
import type { AcpPermissionHandler } from './acp-permission-requests'
import type { AcpAgentError } from '../transport/acp-errors'

export type AcpSessionRuntimeOptions = {
  /** A typed busy refusal confirms this prompt never ran. */
  promptBusy?: (error: AcpAgentError) => boolean
  /** A `-32000` error the agent sends for non-auth failures, kept as `AcpAgentError`. */
  nonAuthServerError?: (error: AcpAgentError) => boolean
  /** Allow overlapping `session/prompt` RPCs for agents that steer in place without `session/cancel`. */
  concurrentPrompts?: boolean
  clientInfo?: InitializeRequest['clientInfo']
  /** Opt-in because advertising forms changes agent behaviour; requests use the generic handlers. */
  clientCapabilities?: Pick<ClientCapabilities, 'elicitation' | 'plan' | '_meta'> & {
    /** Draft ACP subagent notifications (not yet in the generated schema). */
    subagents?: Record<string, never>
  }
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
  'clientCapabilities' | 'promptBusy' | 'nonAuthServerError' | 'steerMethod'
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
    ...(options.clientInfo === undefined ? {} : { clientInfo: options.clientInfo })
  }
}
