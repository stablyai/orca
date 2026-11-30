// What a bot's looks found, and what the owner did with it. Pure: the store persists it.
import type { BotTidyUpState } from './bot-memory-tidy-up'
import { randomUUID } from 'node:crypto'
import { containsSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import {
  SUGGESTION_LIMITS,
  suggestionSource,
  suggestionKey,
  suggestionTitleKey,
  linkCarriesCredential,
  type Suggestion
} from '../../shared/bots/bot-look-around'

const DAY_MS = 24 * 60 * 60 * 1000
/** A dismissed title is refused this long. */
export const DISMISSED_FOR_MS = 30 * DAY_MS
/** An open suggestion this old is dropped even when looks keep failing. */
export const OPEN_FOR_MS = 3 * DAY_MS
/** A started suggestion is refused this long, so the owner isn't asked to start it again. */
export const STARTED_RECALL_MS = 14 * DAY_MS
const MAX_SUGGESTIONS = 200
const MAX_RUNS = 50

export type SuggestionStatus = 'open' | 'started' | 'dismissed' | 'replaced'

export type StoredSuggestion = Suggestion & {
  /** The look that made it, or last suggested it again. */
  runSessionId: string
  status: SuggestionStatus
  resolvedAt?: number
}

export {
  ASLEEP_RETRY_AFTER_MS,
  backgroundRunSessionIds,
  lastRunStartedAt,
  slotTaken,
  withBackgroundRun,
  withoutBackgroundRun,
  type BackgroundRuns,
  type LookAroundRun
} from './bot-background-run-history'
import {
  withBackgroundRun,
  type BackgroundRuns,
  type LookAroundRun,
  type LookUsageLimit
} from './bot-background-run-history'

export type BotLookState = BackgroundRuns & {
  /** When the bot first had a conversation; looks start one interval after it. */
  armedAt?: number
  lastLookNowAt?: number
  suggestions: StoredSuggestion[]
  /** One per dismissed title for its 30 days, kept apart from `suggestions` so their cap never frees one. */
  dismissals: Dismissal[]
  /** When the owner last saw Up next; suggestions made after it count as new. */
  seenAt?: number
  tidyUp?: BotTidyUpState
}

/** `key` is the suggestion's key (see `suggestionKey`); absent in a record from before links keyed it. */
export type Dismissal = { title: string; key?: string; link?: string; at: number }

function dismissalKey(dismissal: Dismissal): string {
  return dismissal.key ?? suggestionKey(dismissal)
}

function matchesSuggestion(
  candidateKey: string,
  candidateTitle: string,
  key: string,
  titleKey: string
): boolean {
  return (
    candidateKey === key || (titleKey !== '' && suggestionTitleKey(candidateTitle) === titleKey)
  )
}

export const EMPTY_BOT_LOOK: BotLookState = { runs: [], suggestions: [], dismissals: [] }

export type SuggestInput = { title: string; why: string; ask: string; link?: string }

export type SuggestOutcome =
  | { ok: true; suggestion: StoredSuggestion }
  | { ok: false; refusal: string }

export const SUGGEST_REFUSALS = {
  notALook: 'Only a look-around run can suggest next steps.',
  full: `You already suggested ${SUGGESTION_LIMITS.perRun} this time. Stop here.`,
  repeated: 'Already suggested in this run.',
  dismissed: 'They dismissed this recently. Don’t suggest it again, in any wording.',
  started: 'They already started this recently. Don’t suggest it again, in any wording.',
  secret: 'The request looks like it contains a credential. Leave secrets out of suggestions.'
} as const

/** The newest saved look stopped by its usage limit: continuing its session finishes that look,
 *  so it may still suggest. Ephemeral looks have no saved provider thread to resume. */
export function continuable(state: BotLookState, run?: LookAroundRun): run is LookAroundRun {
  return Boolean(
    run &&
    run.endedAt !== undefined &&
    run.usageLimited &&
    !run.ephemeral &&
    state.runs.at(-1) === run
  )
}

function keepOnTrim(entry: StoredSuggestion, now: number): boolean {
  const age = now - (entry.resolvedAt ?? entry.createdAt)
  return (
    entry.status === 'open' ||
    (entry.status === 'started' && age <= STARTED_RECALL_MS) ||
    (entry.status === 'dismissed' && age <= DISMISSED_FOR_MS)
  )
}

/** Open suggestions past their age become replaced; resolved ones past the dismiss window go. */
export function expired(state: BotLookState, now: number): BotLookState {
  const retained = state.suggestions
    .map((entry) =>
      entry.status === 'open' && now - entry.createdAt > OPEN_FOR_MS
        ? { ...entry, status: 'replaced' as const, resolvedAt: now }
        : entry
    )
    .filter(
      (entry) =>
        entry.status === 'open' || now - (entry.resolvedAt ?? entry.createdAt) <= DISMISSED_FOR_MS
    )
  let excess = retained.length - MAX_SUGGESTIONS
  const suggestions =
    excess <= 0
      ? retained
      : retained.filter((entry) => {
          if (keepOnTrim(entry, now) || excess <= 0) {
            return true
          }
          excess -= 1
          return false
        })
  const dismissals = state.dismissals.filter((entry) => now - entry.at <= DISMISSED_FOR_MS)
  return { ...state, suggestions, dismissals }
}

export function beginRun(state: BotLookState, sessionId: string, now: number): BotLookState {
  return withBackgroundRun(state, sessionId, now, MAX_RUNS, { ephemeral: true })
}

/** A finished look replaces the open list with what it suggested; a failed one only adds. */
export function endRun(
  state: BotLookState,
  sessionId: string,
  now: number,
  error?: string,
  alerted = false,
  asleep = false,
  usageLimited?: LookUsageLimit
): BotLookState {
  const failure = error
    ? {
        error,
        ...(alerted ? { alerted: true as const } : {}),
        ...(asleep ? { asleep: true as const } : {}),
        ...(usageLimited && !asleep ? { usageLimited } : {})
      }
    : {}
  const runs = state.runs.map((run) =>
    run.sessionId === sessionId && run.endedAt === undefined
      ? { ...run, endedAt: now, ...failure }
      : run
  )
  const suggestions = error
    ? state.suggestions
    : state.suggestions.map((entry) =>
        entry.status === 'open' && entry.runSessionId !== sessionId
          ? { ...entry, status: 'replaced' as const, resolvedAt: now }
          : entry
      )
  return expired({ ...state, runs, suggestions }, now)
}

export function suggest(
  state: BotLookState,
  sessionId: string,
  input: SuggestInput,
  now: number
): { state: BotLookState; outcome: SuggestOutcome } {
  const refuse = (refusal: string) => ({ state, outcome: { ok: false as const, refusal } })
  const run = state.runs.find((candidate) => candidate.sessionId === sessionId)
  if (!run || (run.endedAt !== undefined && !continuable(state, run))) {
    return refuse(SUGGEST_REFUSALS.notALook)
  }
  const key = suggestionKey(input)
  const titleKey = suggestionTitleKey(input.title)
  const thisRun = state.suggestions.filter((entry) => entry.runSessionId === sessionId)
  if (thisRun.some((entry) => suggestionKey(entry) === key)) {
    return refuse(SUGGEST_REFUSALS.repeated)
  }
  if (thisRun.length >= SUGGESTION_LIMITS.perRun) {
    return refuse(SUGGEST_REFUSALS.full)
  }
  if (
    state.dismissals.some(
      (entry) =>
        matchesSuggestion(dismissalKey(entry), entry.title, key, titleKey) &&
        now - entry.at <= DISMISSED_FOR_MS
    )
  ) {
    return refuse(SUGGEST_REFUSALS.dismissed)
  }
  if (
    state.suggestions.some(
      (entry) =>
        entry.status === 'started' &&
        matchesSuggestion(suggestionKey(entry), entry.title, key, titleKey) &&
        now - (entry.resolvedAt ?? entry.createdAt) <= STARTED_RECALL_MS
    )
  ) {
    return refuse(SUGGEST_REFUSALS.started)
  }
  if (
    containsSecretLike(`${input.title}\n${input.why}\n${input.ask}`) ||
    (input.link !== undefined && linkCarriesCredential(input.link))
  ) {
    return refuse(SUGGEST_REFUSALS.secret)
  }
  const source = suggestionSource(input.link)
  const fields = {
    title: input.title,
    why: input.why,
    ask: input.ask,
    ...(input.link ? { link: input.link } : {}),
    ...(source ? { source } : {}),
    runSessionId: sessionId
  }
  // Suggested again: it keeps its id and age, so on screen it neither moves nor reads as new.
  const earlier = state.suggestions.find(
    (entry) => entry.status === 'open' && suggestionKey(entry) === key
  )
  const suggestion: StoredSuggestion = earlier
    ? { id: earlier.id, createdAt: earlier.createdAt, status: 'open', ...fields }
    : { id: randomUUID(), createdAt: now, status: 'open', ...fields }
  const suggestions = earlier
    ? state.suggestions.map((entry) => (entry.id === earlier.id ? suggestion : entry))
    : [...state.suggestions, suggestion]
  return { state: { ...state, suggestions }, outcome: { ok: true, suggestion } }
}

export type ResolveOutcome =
  | { ok: true; suggestion: StoredSuggestion }
  | {
      ok: false
      refusal: 'not_found' | 'already_started' | 'already_dismissed' | 'no_longer_listed'
    }

/** Start or Dismiss moves a suggestion out of open exactly once. */
export function resolve(
  state: BotLookState,
  id: string,
  to: 'started' | 'dismissed',
  now: number
): { state: BotLookState; outcome: ResolveOutcome } {
  const entry = state.suggestions.find((candidate) => candidate.id === id)
  if (!entry) {
    return { state, outcome: { ok: false, refusal: 'not_found' } }
  }
  // An open one past its age expires now, so clients re-read Up next and drop it.
  const late = entry.status === 'open' && now - entry.createdAt > OPEN_FOR_MS
  if (entry.status !== 'open' || late) {
    const refusal =
      entry.status === 'started'
        ? 'already_started'
        : entry.status === 'dismissed'
          ? 'already_dismissed'
          : 'no_longer_listed'
    return { state: late ? expired(state, now) : state, outcome: { ok: false, refusal } }
  }
  const resolved = { ...entry, status: to, resolvedAt: now }
  const key = suggestionKey(entry)
  const dismissals =
    to === 'dismissed'
      ? [
          ...state.dismissals.filter((dismissal) => dismissalKey(dismissal) !== key),
          { title: entry.title, key, ...(entry.link ? { link: entry.link } : {}), at: now }
        ]
      : state.dismissals
  return {
    state: {
      ...state,
      suggestions: state.suggestions.map((candidate) =>
        candidate.id === id ? resolved : candidate
      ),
      dismissals
    },
    outcome: { ok: true, suggestion: resolved }
  }
}

export type LookHistoryEntry = { title: string; link?: string }

/** What the next look is told: what is still listed, what the owner started, what they dismissed. */
export function lookHistory(state: BotLookState, now: number) {
  const toEntry = (title: string, link?: string): LookHistoryEntry =>
    link ? { title, link } : { title }
  const entries = (status: SuggestionStatus, within: number) =>
    state.suggestions
      .filter(
        (entry) => entry.status === status && now - (entry.resolvedAt ?? entry.createdAt) <= within
      )
      .map((entry) => toEntry(entry.title, entry.link))
  const dismissedLinks = new Map<string, string>()
  for (const entry of state.suggestions) {
    if (entry.status === 'dismissed' && entry.link) {
      dismissedLinks.set(suggestionKey(entry), entry.link)
      const titleKey = suggestionTitleKey(entry.title)
      if (titleKey) {
        dismissedLinks.set(`title:${titleKey}`, entry.link)
      }
    }
  }
  return {
    open: entries('open', OPEN_FOR_MS),
    started: entries('started', STARTED_RECALL_MS),
    dismissed: state.dismissals
      .filter((entry) => now - entry.at <= DISMISSED_FOR_MS)
      .map((entry) =>
        toEntry(
          entry.title,
          entry.link ??
            dismissedLinks.get(dismissalKey(entry)) ??
            dismissedLinks.get(`title:${suggestionTitleKey(entry.title)}`)
        )
      )
  }
}
