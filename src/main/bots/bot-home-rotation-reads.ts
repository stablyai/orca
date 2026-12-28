import type { Bot } from '#shared/bot-types'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { selectStructuredAgentContextUsage } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { homeRotationReason } from '#shared/bots/bot-home-rotation'
import type { AgentSessionJournalReads } from '../native-chat/agent-session-journal/journal-reads'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads-types'
import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import { readHomeSummarySource } from './bot-home-summary'

const SOURCE_RETRY_MS = 15 * 60_000
type Facts = {
  sessionId: string
  cursor: AgentJournalCursor
  turns?: number
  context?: AgentSessionContextUsage
}

export class HomeRotationReads {
  private facts: Facts | undefined
  private failedSource:
    | { sessionId: string; cursor: AgentJournalCursor; retryAt: number }
    | undefined

  get measuredCursor(): AgentJournalCursor | null {
    return this.facts?.cursor ?? null
  }

  async reason(
    sessionId: string,
    policy: NonNullable<Bot['homeRotation']>,
    createdAt: number,
    reads: Pick<JournalSqlReads, 'cursor' | 'endedTurnCount' | 'contextUsage'>,
    now: number
  ): Promise<ReturnType<typeof homeRotationReason>> {
    const daily = homeRotationReason(policy, createdAt, 0, null, now)
    if (daily) {
      return daily
    }
    if (policy.setting.afterTurns === null && policy.setting.contextTokens === null) {
      return null
    }
    const cursor = await reads.cursor()
    const facts: Facts =
      this.facts?.sessionId === sessionId && sameJournalCursor(this.facts.cursor, cursor)
        ? this.facts
        : { sessionId, cursor }
    let fetched = false
    if (policy.setting.afterTurns !== null && facts.turns === undefined) {
      facts.turns = await reads.endedTurnCount()
      fetched = true
    }
    const due = homeRotationReason(policy, createdAt, facts.turns ?? 0, null, now)
    if (!due && policy.setting.contextTokens !== null && facts.context === undefined) {
      facts.context = await reads.contextUsage(128)
      fetched = true
    }
    if (fetched && !sameJournalCursor(cursor, await reads.cursor())) {
      return null
    }
    this.facts = facts
    return (
      due ?? homeRotationReason(policy, createdAt, facts.turns ?? 0, facts.context ?? null, now)
    )
  }

  async contextPercent(
    sessionId: string,
    cursor: AgentJournalCursor,
    reads: Pick<JournalSqlReads, 'contextUsage'>
  ): Promise<number | undefined> {
    const cached = this.facts
    const measured =
      cached?.sessionId === sessionId && sameJournalCursor(cached.cursor, cursor)
        ? cached.context
        : undefined
    const context = measured ?? (await reads.contextUsage(128))
    const usage = selectStructuredAgentContextUsage([], context)
    return usage && Number.isFinite(usage.percentage) ? Math.round(usage.percentage) : undefined
  }

  async summarySource(
    sessionId: string,
    cursor: AgentJournalCursor,
    reads: Pick<AgentSessionJournalReads, 'cursor' | 'continuationContext'>,
    now: number
  ) {
    const failed = this.failedSource
    if (
      failed?.sessionId === sessionId &&
      sameJournalCursor(failed.cursor, cursor) &&
      now < failed.retryAt
    ) {
      return null
    }
    try {
      const source = await readHomeSummarySource(sessionId, reads)
      this.failedSource = undefined
      return source
    } catch (error) {
      this.failedSource = { sessionId, cursor, retryAt: now + SOURCE_RETRY_MS }
      throw error
    }
  }
}
