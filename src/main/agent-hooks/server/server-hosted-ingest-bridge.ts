import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { ClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import type { HookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { PrefetchedRolloutReads } from '../../../shared/agent-hook-listener/providers/codex/codex-rollout-prefetch-scope'
import type { NormalizedLocalHook } from './server-types'

export type HostedIngestServerBridge = {
  isCurrent(): boolean
  isStatusCurrent(generation: number): boolean
  isOwnerStateInitialized(): boolean
  initializeStatusHookOwner(): Promise<void>
  onStartupPromptClaim(body: unknown): boolean | 'pending' | undefined
  receiveClaudeAgentView(body: unknown): Promise<Record<string, unknown>>
  onClaudeStatusLine(event: ClaudeStatusLineRateLimits): void
  applyClaudeStatusLineModel(report: ClaudeStatusLineModel): void
  recordTransportInterference(
    source: AgentHookSource | null,
    error: HookRequestTruncatedError
  ): void
  trackEmptyPaneKey(body: unknown): void
  normalizePaneKeyAlias(body: unknown): unknown
  hasTmuxHookCandidate(source: AgentHookSource, body: unknown): boolean
  ingestTmuxHook(source: AgentHookSource, body: unknown): Promise<boolean>
  checkHookOwner(source: AgentHookSource, body: unknown): Promise<unknown> | undefined
  prefetchCodexRollout(body: unknown): Promise<
    | {
        reads: PrefetchedRolloutReads
        release: () => void
      }
    | undefined
  >
  ingestLocalHook(source: AgentHookSource, body: unknown): NormalizedLocalHook['event']
  observeClaudePermission(event: NonNullable<NormalizedLocalHook['event']>): void
  holdHostedClaudePermission(
    decisionHeader: string | undefined,
    event: NonNullable<NormalizedLocalHook['event']>,
    writeReply: (body: string) => void,
    registerCancel: (onCancel: () => void) => void
  ): boolean
}
