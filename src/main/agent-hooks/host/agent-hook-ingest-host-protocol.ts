import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { ClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'

export type IngestHostConfig = {
  statusHooksEnabled: boolean
  statusHookGeneration: number
  pluginPreToolUseDecisionWanted: boolean
}

export type MainToIngestHostMessage =
  | ({
      type: 'start'
      token: string
      env: string
    } & IngestHostConfig)
  | ({
      type: 'config'
    } & IngestHostConfig)
  | {
      type: 'rpc-reply'
      id: number
      status: number
      contentType?: string
      body?: string
    }
  | {
      type: 'stop'
    }

export type IngestBatchItem =
  | {
      kind: 'hook'
      source: AgentHookSource
      hookBody: unknown
      decisionHeader?: string
      statusHookGeneration: number
    }
  | {
      kind: 'claude-statusline'
      statusLineEvent: ClaudeStatusLineRateLimits | null
      modelReport: ClaudeStatusLineModel | null
      statusHookGeneration: number
    }
  | {
      kind: 'transport-interference'
      source: AgentHookSource | null
      bytesRead: number
      contentLength: number
    }

export type IngestHostRpcPayload =
  | {
      kind: 'startup-prompt-claim'
      body: unknown
    }
  | {
      kind: 'claude-agent-view'
      body: unknown
      statusHookGeneration: number
    }
  | {
      kind: 'blocking-hook'
      source: AgentHookSource
      hookBody: unknown
      decisionHeader?: string
      statusHookGeneration: number
    }

export type IngestHostRpcRequest = IngestHostRpcPayload & {
  type: 'rpc'
  id: number
}

export type IngestHostToMainMessage =
  | {
      type: 'ready'
      port: number
    }
  | {
      type: 'start-error'
      message: string
    }
  | {
      type: 'batch'
      items: IngestBatchItem[]
    }
  | IngestHostRpcRequest
  | {
      type: 'rpc-cancel'
      id: number
    }
  | {
      type: 'stopped'
    }

/** Minimal port interface shared by Electron MessagePortMain, parentPort transfers, and Node tests. */
export type IngestHostMessagePort = {
  postMessage(message: unknown): void
  on(event: 'message', listener: (eventOrData: unknown) => void): unknown
  off?(event: 'message', listener: (eventOrData: unknown) => void): unknown
  on(event: 'close', listener: () => void): unknown
  off?(event: 'close', listener: () => void): unknown
  start?(): void
  close?(): void
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Electron MessagePortMain emits `{ data }`; Node worker_threads MessagePort emits the message directly. */
export function unwrapIngestPortMessage(eventOrData: unknown): unknown {
  if (isPlainObject(eventOrData) && 'data' in eventOrData && !('type' in eventOrData)) {
    return eventOrData.data
  }
  return eventOrData
}

const MAIN_TO_HOST_TYPES = new Set(['start', 'config', 'rpc-reply', 'stop'])
const HOST_TO_MAIN_TYPES = new Set([
  'ready',
  'start-error',
  'batch',
  'rpc',
  'rpc-cancel',
  'stopped'
])

export function isMainToIngestHostMessage(value: unknown): value is MainToIngestHostMessage {
  return (
    isPlainObject(value) && typeof value.type === 'string' && MAIN_TO_HOST_TYPES.has(value.type)
  )
}

export function isIngestHostToMainMessage(value: unknown): value is IngestHostToMainMessage {
  return (
    isPlainObject(value) && typeof value.type === 'string' && HOST_TO_MAIN_TYPES.has(value.type)
  )
}
