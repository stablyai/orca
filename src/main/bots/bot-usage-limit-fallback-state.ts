import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import type { BotAgent } from '../../shared/bot-types'
import { normalizeBotFallbackAgents } from '../../shared/bots/bot-fallback'

const UNKNOWN_RESET_TTL_MS = 15 * 60 * 1000

type ExhaustedEntry = { resetsAt: number | undefined; notedAt: number }

export type FallbackPick =
  | { kind: 'none' }
  | { kind: 'switch'; agent: BotAgent; model?: string; effort?: string }
  | { kind: 'exhausted'; earliestResetsAt?: number; exhaustedAgents: string[] }

function agentLabel(agent: string): string {
  return tuiAgentDisplayName(agent) ?? agent
}

export function formatFallbackResetTime(resetsAt: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(resetsAt))
}

export function formatAllFallbacksExhaustedNotice(
  exhaustedAgents: readonly string[],
  earliestResetsAt?: number,
  locale?: string
): string {
  const names = exhaustedAgents.map(agentLabel).join(', ')
  if (earliestResetsAt !== undefined && Number.isFinite(earliestResetsAt)) {
    return `All fallback agents (${names}) have hit usage limits. Earliest reset: ${formatFallbackResetTime(earliestResetsAt, locale)}.`
  }
  return `All fallback agents (${names}) have hit usage limits.`
}

/** Tracks exhausted fallback candidates per chat and chooses the next usable agent or earliest reset. */
export class BotUsageLimitFallbackCoordinator {
  private readonly exhaustedByChat = new Map<string, Map<string, ExhaustedEntry>>()
  private readonly switchedByCut = new Map<string, string>()
  private readonly notifiedKeyByChat = new Map<string, string>()

  pruneExpired(sessionId: string, now: number): void {
    const map = this.exhaustedByChat.get(sessionId)
    if (!map) {
      return
    }
    for (const [agent, entry] of map) {
      const expired =
        entry.resetsAt !== undefined
          ? entry.resetsAt <= now
          : now - entry.notedAt >= UNKNOWN_RESET_TTL_MS
      if (expired) {
        map.delete(agent)
      }
    }
    if (map.size === 0) {
      this.exhaustedByChat.delete(sessionId)
    }
  }

  clearSession(sessionId: string): void {
    this.exhaustedByChat.delete(sessionId)
    this.switchedByCut.delete(sessionId)
    this.notifiedKeyByChat.delete(sessionId)
  }

  retain(openSessionIds: ReadonlySet<string>): void {
    for (const id of this.exhaustedByChat.keys()) {
      if (!openSessionIds.has(id)) {
        this.clearSession(id)
      }
    }
    for (const id of this.switchedByCut.keys()) {
      if (!openSessionIds.has(id)) {
        this.switchedByCut.delete(id)
      }
    }
    for (const id of this.notifiedKeyByChat.keys()) {
      if (!openSessionIds.has(id)) {
        this.notifiedKeyByChat.delete(id)
      }
    }
  }

  recordExhausted(
    sessionId: string,
    agent: string,
    resetsAt: number | undefined,
    now: number
  ): void {
    this.pruneExpired(sessionId, now)
    let map = this.exhaustedByChat.get(sessionId)
    if (!map) {
      map = new Map()
      this.exhaustedByChat.set(sessionId, map)
    }
    const existing = map.get(agent)
    const nextResetsAt =
      resetsAt !== undefined && Number.isFinite(resetsAt)
        ? existing?.resetsAt !== undefined
          ? Math.max(existing.resetsAt, resetsAt)
          : resetsAt
        : existing?.resetsAt
    map.set(agent, { resetsAt: nextResetsAt, notedAt: now })
  }

  alreadySwitchedForCut(sessionId: string, turnItemId: string): boolean {
    return this.switchedByCut.get(sessionId) === turnItemId
  }

  markSwitchedForCut(sessionId: string, turnItemId: string): void {
    this.switchedByCut.set(sessionId, turnItemId)
    this.notifiedKeyByChat.delete(sessionId)
  }

  pickNextFallback(input: {
    sessionId: string
    currentAgent: string
    fallbackAgents:
      | readonly (string | { agent: string; model?: string; effort?: string })[]
      | undefined
    blockedProviders: ReadonlySet<string>
    supportsAgent: (agent: BotAgent) => boolean
    now: number
  }): FallbackPick {
    const list = normalizeBotFallbackAgents(input.fallbackAgents)
    if (list.length === 0) {
      return { kind: 'none' }
    }
    this.pruneExpired(input.sessionId, input.now)
    const exhausted = this.exhaustedByChat.get(input.sessionId)
    const currentIndex = list.findIndex((entry) => entry.agent === input.currentAgent)
    const ordered =
      currentIndex !== -1 ? [...list.slice(currentIndex + 1), ...list.slice(0, currentIndex)] : list
    for (const candidate of ordered) {
      if (candidate.agent === input.currentAgent) {
        continue
      }
      const entry = exhausted?.get(candidate.agent)
      if (entry && (entry.resetsAt === undefined || entry.resetsAt > input.now)) {
        continue
      }
      if (input.blockedProviders.has(candidate.agent)) {
        continue
      }
      if (!input.supportsAgent(candidate.agent)) {
        continue
      }
      return {
        kind: 'switch',
        agent: candidate.agent,
        ...(candidate.model ? { model: candidate.model } : {}),
        ...(candidate.effort ? { effort: candidate.effort } : {})
      }
    }
    const exhaustedAgents: string[] = [input.currentAgent]
    for (const candidate of list) {
      if (!exhaustedAgents.includes(candidate.agent)) {
        exhaustedAgents.push(candidate.agent)
      }
    }
    let earliestResetsAt: number | undefined
    if (exhausted) {
      for (const entry of exhausted.values()) {
        if (
          entry.resetsAt !== undefined &&
          Number.isFinite(entry.resetsAt) &&
          entry.resetsAt > input.now
        ) {
          earliestResetsAt =
            earliestResetsAt === undefined
              ? entry.resetsAt
              : Math.min(earliestResetsAt, entry.resetsAt)
        }
      }
    }
    return {
      kind: 'exhausted',
      ...(earliestResetsAt !== undefined ? { earliestResetsAt } : {}),
      exhaustedAgents
    }
  }

  /** Claims a single deduped notification for an all-exhausted state; returns null if already notified. */
  claimExhaustedNotification(
    sessionId: string,
    turnItemId: string,
    exhaustedAgents: readonly string[],
    earliestResetsAt?: number
  ): string | null {
    const key = JSON.stringify([turnItemId, earliestResetsAt ?? null, [...exhaustedAgents].sort()])
    if (this.notifiedKeyByChat.get(sessionId) === key) {
      return null
    }
    this.notifiedKeyByChat.set(sessionId, key)
    return formatAllFallbacksExhaustedNotice(exhaustedAgents, earliestResetsAt)
  }
}
