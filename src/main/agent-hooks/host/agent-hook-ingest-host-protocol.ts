import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { ClaudeStatusLineRateLimitsEvent } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { ClaudeStatusLineModelReport } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'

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
      statusLineEvent: ClaudeStatusLineRateLimitsEvent | null
      modelReport: ClaudeStatusLineModelReport | null
      statusHookGeneration: number
    }
  | {
      kind: 'transport-interference'
      source: AgentHookSource | null
      errorName: string
      errorMessage: string
      errorCode?: string
    }

export type IngestHostRpcRequest =
  | {
      type: 'rpc'
      id: number
      kind: 'startup-prompt-claim'
      body: unknown
    }
  | {
      type: 'rpc'
      id: number
      kind: 'claude-agent-view'
      body: unknown
      statusHookGeneration: number
    }
  | {
      type: 'rpc'
      id: number
      kind: 'blocking-hook'
      source: AgentHookSource
      hookBody: unknown
      decisionHeader?: string
      statusHookGeneration: number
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

/** Electron MessagePortMain emits `{ data }`; Node worker_threads MessagePort emits the message directly. */
export function unwrapIngestPortMessage(eventOrData: unknown): unknown {
  if (
    typeof eventOrData === 'object' &&
    eventOrData !== null &&
    'data' in eventOrData &&
    !('type' in eventOrData)
  ) {
    return (eventOrData as { data: unknown }).data
  }
  return eventOrData
}
