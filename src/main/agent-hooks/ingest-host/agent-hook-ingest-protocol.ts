import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { ClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'

export type IngestHostBatchEvent =
  | {
      kind: 'hook'
      source: AgentHookSource
      body: unknown
      decisionHeader?: string
    }
  | {
      kind: 'claude-statusline'
      rateLimits: ClaudeStatusLineRateLimits | null
      modelReport: ClaudeStatusLineModel | null
    }
  | {
      kind: 'transport-interference'
      source: AgentHookSource | null
      message: string
    }

export type IngestHostRpcRequest =
  | {
      type: 'rpc-request'
      id: number
      kind: 'startup-prompt-claim'
      body: unknown
    }
  | {
      type: 'rpc-request'
      id: number
      kind: 'claude-agent-view'
      body: unknown
    }
  | {
      type: 'rpc-request'
      id: number
      kind: 'hook-decision'
      source: AgentHookSource
      body: unknown
      decisionHeader?: string
    }

export type IngestHostToMainMessage =
  | { type: 'listening'; port: number }
  | { type: 'start-error'; message: string }
  | { type: 'batch'; events: IngestHostBatchEvent[] }
  | IngestHostRpcRequest
  | { type: 'rpc-aborted'; id: number }
  | { type: 'stopped' }

export type MainToIngestHostMessage =
  | {
      type: 'start'
      token: string
      statusHooksEnabled: boolean
      pluginWantsPreToolDecision: boolean
    }
  | {
      type: 'config'
      statusHooksEnabled?: boolean
      pluginWantsPreToolDecision?: boolean
    }
  | {
      type: 'http-reply'
      id: number
      status: number
      contentType?: string
      body?: string
    }
  | { type: 'stop' }

export type IngestHostPort = {
  postMessage: (message: IngestHostToMainMessage) => void
  on: (event: 'message', listener: (event: { data: MainToIngestHostMessage }) => void) => void
  start?: () => void
  close?: () => void
}
