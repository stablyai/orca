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

function exhaustedNotificationKey(
  turnItemId: string,
  exhaustedAgents: readonly string[],
  earliestResetsAt?: number
): string {
  return JSON.stringify([turnItemId, earliestResetsAt ?? null, [...exhaustedAgents].sort()])
}

/** Tracks exhausted fallback candidates per chat and chooses the next usable agent or earliest reset. */
export class BotUsageLimitFallbackCoordinator {
  private readonly exhaustedByChat = new Map<string, Map<string, ExhaustedEntry>>()
  private readonly switchedByCut = new Map<string, string>()
  private readonly notifiedKeyByChat = new Map<string, string>()
  private readonly pendingContinuations = new Map<string, { turnItemId: string; agent: string }>()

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
    this.pendingContinuations.delete(sessionId)
  }

  /** Forgets every chat, as when the host shuts down. */
  clear(): void {
    this.exhaustedByChat.clear()
    this.switchedByCut.clear()
    this.notifiedKeyByChat.clear()
    this.pendingContinuations.clear()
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
    for (const id of this.pendingContinuations.keys()) {
      if (!openSessionIds.has(id)) {
        this.pendingContinuations.delete(id)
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

  /** The switch committed but its continue is not accepted yet; later passes retry it. */
  markContinuationPending(sessionId: string, turnItemId: string, agent: string): void {
    this.pendingContinuations.set(sessionId, { turnItemId, agent })
  }

  pendingContinuation(
    sessionId: string,
    turnItemId: string
  ): { turnItemId: string; agent: string } | undefined {
    const pending = this.pendingContinuations.get(sessionId)
    return pending?.turnItemId === turnItemId ? pending : undefined
  }

  clearContinuationPending(sessionId: string): void {
    this.pendingContinuations.delete(sessionId)
  }

  pickNextFallback(input: {
    sessionId: string
    currentAgent: string
    fallbackAgents:
      | readonly (string | { agent: string; model?: string; effort?: string })[]
      | undefined
    blockedProviders: ReadonlySet<string>
    /** Reset times other chats reported for the providers in `blockedProviders`. */
    blockedResets?: ReadonlyMap<string, number>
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
    // Only the current agent and the configured fallbacks count: a removed agent's reset is not one
    // this chat can switch to.
    const known: (number | undefined)[] = []
    for (const agent of exhaustedAgents) {
      known.push(exhausted?.get(agent)?.resetsAt, input.blockedResets?.get(agent))
    }
    let earliestResetsAt: number | undefined
    for (const resetsAt of known) {
      if (resetsAt !== undefined && Number.isFinite(resetsAt) && resetsAt > input.now) {
        earliestResetsAt =
          earliestResetsAt === undefined ? resetsAt : Math.min(earliestResetsAt, resetsAt)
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
    const key = exhaustedNotificationKey(turnItemId, exhaustedAgents, earliestResetsAt)
    if (this.notifiedKeyByChat.get(sessionId) === key) {
      return null
    }
    this.notifiedKeyByChat.set(sessionId, key)
    return formatAllFallbacksExhaustedNotice(exhaustedAgents, earliestResetsAt)
  }

  /** Lets a later pass send the notice again after its journal write failed. */
  releaseExhaustedNotification(
    sessionId: string,
    turnItemId: string,
    exhaustedAgents: readonly string[],
    earliestResetsAt?: number
  ): void {
    const key = exhaustedNotificationKey(turnItemId, exhaustedAgents, earliestResetsAt)
    if (this.notifiedKeyByChat.get(sessionId) === key) {
      this.notifiedKeyByChat.delete(sessionId)
    }
  }
}
