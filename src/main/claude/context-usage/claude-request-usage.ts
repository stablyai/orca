import {
  contextTokensFromUsage,
  MAX_CONTEXT_MODEL_ID_CHARS,
  type AgentSessionContextLastRequest,
  type AgentSessionContextUsage
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudeRecord, claudeText } from '../structured/journal/claude-structured-item-translation'
import {
  claudeRequestSplit,
  claudeTokenUsage,
  type ClaudeContextReport,
  type ClaudeContextReportTarget
} from './claude-context-usage'

function turnKey(target: ClaudeContextReportTarget): string | null {
  return target ? agentJournalItemKey(target) : null
}

/** The CLI may keep reporting pre-compaction apiUsage. Only a newly acquired chat can seed from it. */
export class ClaudeRequestUsage {
  private apiUsageUsable = true
  private latest?: { turn: string | null; split: AgentSessionContextLastRequest }

  forget(): void {
    this.apiUsageUsable = false
    this.latest = undefined
  }

  observeResponse(message: unknown, target: ClaudeContextReportTarget, at: number) {
    this.apiUsageUsable = false
    const response = claudeRecord(message)
    const usage = claudeTokenUsage(response?.usage)
    // Synthetic responses have zero usage and placeholder models.
    if (!usage || contextTokensFromUsage(usage) === 0) {
      this.latest = undefined
      return null
    }
    const lastRequest = claudeRequestSplit(response?.usage, usage, at)
    this.latest = { turn: turnKey(target), split: lastRequest }
    const named = claudeText(response?.model)
    const model = named && named.length <= MAX_CONTEXT_MODEL_ID_CHARS ? named : null
    return { usage, lastRequest, model, id: claudeText(response?.id) }
  }

  forReport(
    target: ClaudeContextReportTarget,
    { apiUsage, usedTokens, capturedAt }: ClaudeContextReport
  ): AgentSessionContextLastRequest {
    if (this.apiUsageUsable && apiUsage) {
      // A request larger than the count now in use predates a compaction this acquisition never saw.
      return apiUsage.kind === 'measured' &&
        apiUsage.cacheReadTokens + apiUsage.freshInputTokens > usedTokens
        ? { kind: 'unknown', capturedAt }
        : apiUsage
    }
    return this.latest?.turn === turnKey(target)
      ? this.latest.split
      : { kind: 'unknown', capturedAt }
  }

  reportUsage(
    target: ClaudeContextReportTarget,
    answer: ClaudeContextReport,
    replacesUsed: boolean
  ): AgentSessionContextUsage {
    const { apiUsage: _apiUsage, ...report } = answer
    const window = { tokens: report.windowTokens, capturedAt: report.capturedAt }
    if (!replacesUsed) {
      return { window }
    }
    return {
      used: { kind: 'report', ...report },
      window,
      lastRequest: this.forReport(target, answer)
    }
  }
}
