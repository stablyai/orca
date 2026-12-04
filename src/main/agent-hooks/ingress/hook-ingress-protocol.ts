import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { HookHttpReply, HookHttpRequest } from './hook-http-request'

export type HookIngressInput =
  | { type: 'shutdown' }
  | { type: 'handled'; id: number }
  | { type: 'diagnosticsReceived' }
  | { type: 'generation'; generation: number }
  | { type: 'timeout'; id: number; ms: number }
  | { type: 'reply'; id: number; reply: HookHttpReply; confirm: boolean }

export type HookIngressOutput =
  | { type: 'listening'; port: number }
  | { type: 'failed'; reason: string }
  | {
      type: 'diagnostics'
      droppedTools: number
      truncated?: {
        source: AgentHookSource | null
        bytesRead: number
        contentLength: number
        count: number
      }
    }
  | { type: 'request'; id: number; request: HookHttpRequest }
  | { type: 'closed'; id: number; delivered: boolean }

export type HookIngressStart = {
  token: string
  generation: number
}

// Limit serialized requests delivered to main while the listener continues accepting input.
export const HOOK_INGRESS_RELAY_CREDIT_BYTES = 8 * 2 ** 20

export const HOOK_INGRESS_HOST_NAME = 'Orca Hook Ingress'

// The longest supported response is a Claude permission hold (122 s plus 5 s transport grace).
export const HOOK_INGRESS_REQUEST_CEILING_MS = 130_000
