import type { IncomingHttpHeaders } from 'node:http'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { HookTransportInterferenceReport } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { AgentHookServerLifecycle } from '../server/server-lifecycle'
import type { TerminalModelWait } from '../server/server-model-wait'
import type {
  EnrichedAgentHookEventPayload,
  HookServerStartOptions,
  PaneKeyAliasPersistenceListener
} from '../server/server-types'
import type { AgentToolCallOwner } from '../tool-events/agent-tool-call-reader'
import type { PaneRendererMeta } from './agent-hook-renderer-event'

/** Direct MessagePort messages sent from the utility host to renderer windows. */
export type AgentStatusDirectPortMessage =
  | { type: 'set'; payload: AgentStatusIpcPayload }
  | { type: 'clear'; payload: AgentStatusClearIpcPayload }

/** Fire-and-forget mutating methods forwarded from main to the utility host. */
export type AgentHookHostCommandMethod =
  | 'setStatusHooksEnabled'
  | 'ingestRemote'
  | 'beginRemoteRelaySession'
  | 'dropStatusEntry'
  | 'dropStatusEntriesByTabPrefix'
  | 'dropStatusEntriesForRemovedWorktree'
  | 'dropPersistedStatusEntry'
  | 'dropPersistedStatusEntries'
  | 'clearPaneState'
  | 'registerPaneKeyAlias'
  | 'clearPaneKeyAliasesForPty'
  | 'transferPaneAuthority'
  | 'retirePaneAuthority'
  | 'restorePaneAuthority'
  | 'returnPaneAuthority'
  | 'retireSleepingPaneOnSpawn'
  | 'forgetRefusedPaneResume'
  | 'recordLaunchResumeIdentity'
  | 'attestCompatibilityAuthority'
  | 'pruneUnplacedPanes'
  | 'forgetAgentExit'
  | 'forgetAgentExitBefore'
  | 'settleTerminalPaneSleep'

export type AgentHookHostCommand = {
  [K in AgentHookHostCommandMethod]: {
    method: K
    args: Parameters<AgentHookServerLifecycle[K]>
  }
}[AgentHookHostCommandMethod]

/** Async RPC methods invoked on the utility host that return a result to main. */
export type AgentHookHostRpcMethod =
  | 'inferInterrupt'
  | 'inferQuestionAnswered'
  | 'whenRestoredOwnersChecked'
  | 'flushStatusPersistSync'

export type AgentHookHostRpc = {
  [K in AgentHookHostRpcMethod]: {
    method: K
    args: Parameters<AgentHookServerLifecycle[K]>
  }
}[AgentHookHostRpcMethod]

/** Rare host -> main callbacks for features owned by main (plugins, startup prompt claim, PTY lifecycle). */
export type AgentHookMainCallbackRequest =
  | { method: 'startupPromptClaim'; body: unknown }
  | { method: 'toolPluginHook'; event: 'agent.tool.before' | 'agent.tool.after'; payload: unknown }
  | { method: 'terminalLifecycle.confirmProcessExit'; paneKey: string; agent: string }
  | { method: 'terminalLifecycle.confirmShellAlone'; paneKey: string; agent?: string }
  | { method: 'terminalLifecycle.modelWaitElapsed'; paneKey: string; wait: TerminalModelWait }
  | { method: 'terminalLifecycle.retireSavedRecord'; paneKey: string; exitedAt: number }
  | { method: 'terminalLifecycle.agentExited'; paneKey: string }

export type AgentHookMainToHostMessage =
  | { type: 'start'; reqId: number; options?: HookServerStartOptions }
  | { type: 'stop'; reqId?: number; options?: { keepStatus?: boolean } }
  | { type: 'command'; command: AgentHookHostCommand }
  | { type: 'rpc'; reqId: number; rpc: AgentHookHostRpc }
  | { type: 'paneMeta'; paneKey: string; meta: PaneRendererMeta | null }
  | { type: 'pluginToolHooksWanted'; before: boolean; after: boolean }
  | { type: 'mainRpcReply'; reqId: number; result?: unknown; error?: string }

export type AgentHookStatusBatch = {
  updates: EnrichedAgentHookEventPayload[]
  clears: AgentStatusClearIpcPayload[]
  drops: string[]
}

export type AgentHookHostToMainMessage =
  | {
      type: 'started'
      reqId: number
      port: number
      token: string
      env: string
      endpointFilePath: string | null
      rows: EnrichedAgentHookEventPayload[]
    }
  | { type: 'startError'; reqId: number; message: string }
  | { type: 'stopped'; reqId?: number }
  | { type: 'rpcReply'; reqId: number; result?: unknown; error?: string }
  | { type: 'statusBatch'; batch: AgentHookStatusBatch }
  | { type: 'claudeStatusLine'; event: ClaudeStatusLineRateLimits }
  | { type: 'transportInterference'; report: HookTransportInterferenceReport }
  | { type: 'paneKeyAliasPersist'; entries: Parameters<PaneKeyAliasPersistenceListener>[0] }
  | { type: 'mainRpc'; reqId: number; request: AgentHookMainCallbackRequest }

export type ToolPluginHookRequest = {
  source: AgentHookSource
  body: unknown
  headers: IncomingHttpHeaders
  owner: AgentToolCallOwner
}
