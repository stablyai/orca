import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { HookHttpRequest, HookHttpResponse } from './hook-http-request'
export type HookIngressInput =
  | { type: 'shutdown' }
  | { type: 'handled'; id: number }
  | { type: 'diagnosticsReceived' }
  | { type: 'generation'; generation: number }
  | { type: 'timeout'; id: number; ms: number }
  | { type: 'reply'; id: number; args: Parameters<HookHttpResponse['end']> }

export type HookIngressTruncation = {
  source: AgentHookSource | null
  bytesRead: number
  contentLength: number
  count: number
}
export type HookIngressOutput =
  | { type: 'listening'; port: number }
  | { type: 'generationApplied'; generation: number }
  | { type: 'failed'; reason: string }
  | { type: 'diagnostics'; droppedTools: number; truncated: HookIngressTruncation[] }
  | { type: 'request'; id: number; request: HookHttpRequest }
  | { type: 'closed'; id: number; delivered: boolean }
export type HookIngressStart = { token: string; generation: number }
export const HOOK_INGRESS_HOST_NAME = 'Orca Hook Ingress'
// Covers a 122-second permission hold and five seconds of transport grace.
export const HOOK_INGRESS_REQUEST_CEILING_MS = 130_000
export const CLAUDE_PERMISSION_REQUEST_DECISION = 'claude-permission-request-v1'
// Leave four seconds to return the answer before the managed sender gives up.
export const CLAUDE_PERMISSION_HOLD_BUDGET_MS = 122_000

export function hookIngressNow(): number {
  return performance.timeOrigin + performance.now()
}
