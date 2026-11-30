import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { ClaudeStatusLineRateLimitsEvent } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { ClaudeStatusLineModelReport } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import type { PrefetchedRolloutReads } from '../../../shared/agent-hook-listener/providers/codex/codex-rollout-prefetch-scope'
import type { NormalizedLocalHook } from './server-types'

export type HostedIngestServerBridge = {
  isCurrent(): boolean
  isStatusCurrent(generation: number): boolean
  isOwnerStateInitialized(): boolean
  initializeStatusHookOwner(): Promise<void>
  onStartupPromptClaim(body: unknown): boolean | 'pending' | undefined
  receiveClaudeAgentView(body: unknown): Promise<Record<string, unknown>>
  onClaudeStatusLine(event: ClaudeStatusLineRateLimitsEvent): void
  applyClaudeStatusLineModel(report: ClaudeStatusLineModelReport): void
  recordTransportInterference(source: AgentHookSource | null, error: Error): void
  trackEmptyPaneKey(body: unknown): void
  normalizePaneKeyAlias(body: unknown): unknown
  hasTmuxHookCandidate(source: AgentHookSource, body: unknown): boolean
  ingestTmuxHook(source: AgentHookSource, body: unknown): Promise<boolean>
  checkHookOwner(source: AgentHookSource, body: unknown): Promise<unknown> | undefined
  prefetchCodexRollout(body: unknown): Promise<{
    reads: PrefetchedRolloutReads
    release: () => void
  } | undefined>
  ingestLocalHook(source: AgentHookSource, body: unknown): NormalizedLocalHook['event']
  observeClaudePermission(event: NonNullable<NormalizedLocalHook['event']>): void
  holdHostedClaudePermission(
    decisionHeader: string | undefined,
    event: NonNullable<NormalizedLocalHook['event']>,
    writeReply: (body: string) => void,
    registerCancel: (onCancel: () => void) => void
  ): boolean
}
