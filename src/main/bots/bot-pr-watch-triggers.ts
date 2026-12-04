// Types, single-owner resolution, and repo/bot-level + budgeted PR-state ConnectorTrigger builder.
import { createHash } from 'node:crypto'
import type { Automation } from '../../shared/automations/automation-definition'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import { GITHUB2_EVENT_KINDS } from '../../shared/automation-github-triggers'
import type { Bot } from '../../shared/bot-types'
import {
  CONNECTOR_CLIENT_LIMITS,
  type ConnectorTrigger
} from '../../shared/connectors/connector-cloud-contract'

export const PR_WATCH_MAX_CI_CONFLICT_CYCLES = 3
export const PR_WATCH_MAX_COMMENT_ONLY_WAKES = 10
export const PR_WATCH_INACTIVITY_CUTOFF_MS = 3 * 24 * 60 * 60 * 1000
export const PR_WATCH_DRAFT_RETRY_COOLDOWN_MS = 5 * 60 * 1000
export const SHARED_PR_EVENTS = [
  'ci_failed',
  'pr_merged',
  'pr_closed',
  'pr_pushed',
  'pr_ready',
  'review',
  'review_comment',
  'comment'
] as const
export const STATE_PR_EVENTS = ['ci_passed', 'pr_conflicted'] as const

export type BotPrWatchEventKind =
  | (typeof SHARED_PR_EVENTS)[number]
  | (typeof STATE_PR_EVENTS)[number]
export type BotPrWatchSafetyPause = 'ci_conflict_cap' | 'comment_cap' | 'human_takeover'
/** Null = active; `'merged'|'closed'` = terminal tombstone; `'item_closed'` = closed item pause. */
export type BotPrWatchPauseReason =
  | BotPrWatchSafetyPause
  | 'manual_stop'
  | 'item_closed'
  | 'merged'
  | 'closed'

export type BotPrWatchRecord = {
  botId: string
  prSubject: string
  itemUid: string
  chatId: string
  pausedReason: BotPrWatchPauseReason | null
  ciCycles: number
  commentWakes: number
  headSha: string | null
  awaitingPush: boolean
  draft: boolean | null
  draftCheckedAt: number | null
  ownerEventId: number
  scannedEventId: number
  humanAt: number
  lastEventAt: number
  lastKey: string | null
  createdAt: number
  updatedAt: number
}
export type BotPrWatchPatch = Partial<Omit<BotPrWatchRecord, 'botId' | 'prSubject' | 'createdAt'>>

const PREFIX = 'bot-pr-watch:'
const MAX_TRIGGER_PLACES = 10
const PR_RE =
  /^(?:https?:\/\/(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+)(?:#|\/pull\/)([1-9]\d*)(?:\/(?:files|checks|commits))?\/?(?:[?#].*)?$/i
const LIFECYCLE = new Set([
  'ci_failed',
  'ci_passed',
  'ci_finished',
  'pr_conflicted',
  'pr_merged',
  'pr_closed'
])
const SHARED_SET = new Set<string>(SHARED_PR_EVENTS)
const STATE_SET = new Set<string>(STATE_PR_EVENTS)
const GH2_SET = new Set<string>(GITHUB2_EVENT_KINDS)

export const botPrWatchAutomationId = (botId: string) => `${PREFIX}${botId}`
export const isBotPrWatchAutomationId = (id: string) => id.startsWith(PREFIX)
export const isWatchActive = (w: Pick<BotPrWatchRecord, 'pausedReason'>) => w.pausedReason === null
export const isWatchTerminal = (w: Pick<BotPrWatchRecord, 'pausedReason'>) =>
  w.pausedReason === 'merged' || w.pausedReason === 'closed'
export const isSafetyPause = (r: BotPrWatchPauseReason | null): r is BotPrWatchSafetyPause =>
  r === 'ci_conflict_cap' || r === 'comment_cap' || r === 'human_takeover'

export function normalizePrWatchSubject(raw: string): string | null {
  const m = PR_RE.exec(raw.trim())
  return m ? `${m[1]}/${m[2]}#${m[3]}`.toLowerCase() : null
}

/** Single PR subject an enabled explicit/user `watch-pr` automation (including ref-resolved `once`) follows. */
export function watchedExplicitPrSubject(
  a: Pick<Automation, 'enabled' | 'bot' | 'on' | 'once' | 'dtstart'>
): string | null {
  if (!a.enabled || !a.bot || hasAutomationSchedule(a) || !a.on?.length) {
    return null
  }
  const subjectOf = (t: (typeof a.on)[number]) =>
    t.source === 'github' && t.subject
      ? normalizePrWatchSubject(t.names?.[t.subject] ?? t.subject)
      : null
  const pr = subjectOf(a.on[0]!)
  return pr && a.on.every((t) => subjectOf(t) === pr) && a.on.some((t) => LIFECYCLE.has(t.event))
    ? pr
    : null
}

export function parseBotPrWatchTriggerId(
  id: string
): { event: BotPrWatchEventKind; subject?: string } | null {
  if (id.startsWith('bpw:')) {
    const ev = id.slice(4)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated against SHARED_SET.
    return SHARED_SET.has(ev) ? { event: ev as BotPrWatchEventKind } : null
  }
  const rest = id.startsWith('bpw-s:') ? id.slice(6) : ''
  const sep = rest.indexOf(':')
  const ev = sep > 0 ? rest.slice(0, sep) : ''
  if (!STATE_SET.has(ev)) {
    return null
  }
  const tail = rest.slice(sep + 1)
  if (/^h:[0-9a-f]{16}$/.test(tail)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated against STATE_SET.
    return { event: ev as BotPrWatchEventKind }
  }
  const pr = normalizePrWatchSubject(tail)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated against STATE_SET.
  return pr ? { event: ev as BotPrWatchEventKind, subject: pr } : null
}

/** Strictly one owner bot per PR: explicit `watch-pr` wins; else newest human activity / update wins. */
export function resolveBotPrWatchOwner(
  watches: readonly BotPrWatchRecord[],
  hasExplicit: boolean
): BotPrWatchRecord | null {
  const active = hasExplicit ? [] : watches.filter(isWatchActive)
  const ts = (w: BotPrWatchRecord) => Math.max(w.humanAt, w.updatedAt, w.createdAt)
  return active.sort((a, b) => ts(b) - ts(a) || a.botId.localeCompare(b.botId))[0] ?? null
}

function stateTriggerId(event: string, pr: string): string {
  const plain = `bpw-s:${event}:${pr}`
  if (plain.length <= CONNECTOR_CLIENT_LIMITS.maxBotIdLength) {
    return plain
  }
  return `bpw-s:${event}:h:${createHash('sha256').update(pr).digest('hex').slice(0, 16)}`
}

/** At most 8 repo/bot-level rules per active bot (event-prioritized fairly across bots), plus remaining Hello slots for per-PR state rules. */
export function buildBotPrWatchTriggers(
  watches: readonly BotPrWatchRecord[],
  bots: readonly Pick<Bot, 'id' | 'paused' | 'github'>[],
  maxSlots: number,
  includeGitHub2: boolean,
  explicitPrs?: ReadonlySet<string>
): ConnectorTrigger[] {
  const eligible =
    maxSlots > 0
      ? new Set(bots.filter((b) => !b.paused && Boolean(b.github)).map((b) => b.id))
      : null
  if (!eligible || watches.length === 0) {
    return []
  }
  const byBot = new Map<string, Set<string>>()
  const byPr = new Map<string, BotPrWatchRecord[]>()
  for (const w of watches) {
    if (!isWatchActive(w) || !eligible.has(w.botId)) {
      continue
    }
    ;(byBot.get(w.botId) ?? byBot.set(w.botId, new Set()).get(w.botId)!).add(
      w.prSubject.slice(0, w.prSubject.indexOf('#'))
    )
    ;(byPr.get(w.prSubject) ?? byPr.set(w.prSubject, []).get(w.prSubject)!).push(w)
  }
  const botEntries = [...byBot.keys()].sort().map((botId) => {
    const repos = [...byBot.get(botId)!].sort()
    const fitsWire =
      repos.length <= MAX_TRIGGER_PLACES &&
      repos.every((r) => r.length <= CONNECTOR_CLIENT_LIMITS.maxBotIdLength)
    return { botId, place: fitsWire ? { in: repos } : {} }
  })
  const sharedEvents = includeGitHub2
    ? SHARED_PR_EVENTS
    : SHARED_PR_EVENTS.filter((e) => !GH2_SET.has(e))
  const out: ConnectorTrigger[] = []
  for (const event of sharedEvents) {
    for (const { botId, place } of botEntries) {
      if (out.length >= maxSlots) {
        return out
      }
      out.push({
        id: `bpw:${event}`,
        automationId: botPrWatchAutomationId(botId),
        botId,
        source: 'github',
        event,
        ...place,
        graceMinutes: 60
      })
    }
  }
  if (!includeGitHub2 || out.length + STATE_PR_EVENTS.length > maxSlots) {
    return out
  }
  const winners = [...byPr.entries()]
    .flatMap(([pr, list]) =>
      explicitPrs?.has(pr) ? [] : (resolveBotPrWatchOwner(list, false) ?? [])
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.prSubject.localeCompare(b.prSubject))
  for (const w of winners) {
    if (out.length + STATE_PR_EVENTS.length > maxSlots) {
      break
    }
    for (const event of STATE_PR_EVENTS) {
      out.push({
        id: stateTriggerId(event, w.prSubject),
        automationId: botPrWatchAutomationId(w.botId),
        botId: w.botId,
        source: 'github',
        event,
        subject: w.prSubject,
        graceMinutes: 60
      })
    }
  }
  return out
}

export const botPrWatchTriggersSignature = (triggers: readonly ConnectorTrigger[]) =>
  triggers
    .map((t) =>
      t.source === 'webhook'
        ? t.id
        : `${t.botId}:${t.id}:${t.subject ?? ''}:${t.in?.join(',') ?? '*'}`
    )
    .join('|')
