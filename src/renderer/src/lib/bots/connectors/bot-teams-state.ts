// Whether a computer's Orca account has Microsoft Teams, asked once for all of its bots, and then each
// bot's companies as Orca Cloud reports them. `off`: it doesn't, so no surface asks more or offers it.
import { useEffect, useSyncExternalStore } from 'react'
import {
  BOT_TEAMS_OFF,
  BOT_TEAMS_OWNER_SETS_UP,
  type ConnectorBotTeamsCompany
} from '#shared/connector-bot-teams-contract'
import { BOT_SLACK_DESKTOP_ERRORS, type BotSlackResult } from '#shared/connector-bot-slack-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { botTeamsCalls } from '../../bot-connector-host-calls'
import { botsExpect, subscribeToBotChanges } from '../../bot-catalog-snapshot'
import type { BotRef } from '../../bot-hosts'
import { createConnectorHostState } from '../../connector-host-state'
import { hostConnectorAccount } from '../../signed-in-orca-account'

export type BotTeamsView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; companies: readonly ConnectorBotTeamsCompany[] }
  | { status: 'failed'; error: string }

/** `setUp`: this window may set a bot up there, which a teammate can't on every cloud.
 *  `failed`: nobody can say, which is not on. */
type TeamsOffer =
  | { status: 'loading' }
  | { status: 'on'; setUp: boolean }
  | { status: 'off' }
  | { status: 'failed'; error: string }

const LOADING: BotTeamsView = { status: 'loading' }
const OFF: BotTeamsView = { status: 'off' }
// Making the app takes Orca minutes at most; an admin may answer hours later.
const MAKING_MS = 10 * 60_000
const WAIT_MS = 24 * 60 * 60_000
const MISSED_LOOKS = 10
const OFTEN_MS = 60_000

const isOff = (error: string): boolean => error === BOT_TEAMS_OFF || error === 'teams_not_allowed'

// Another look may answer; any other refusal ends the wait and is said.
const PASSING_ERRORS: ReadonlySet<string> = new Set([
  BOT_SLACK_DESKTOP_ERRORS.failed,
  BOT_SLACK_DESKTOP_ERRORS.unreachable,
  // Any refusal a teammate isn't told the reason of.
  'connect_failed',
  'rate_limited',
  'unanswered'
])

const OFFERED: TeamsOffer = { status: 'on', setUp: true }
const OWNER_SETS_UP: TeamsOffer = { status: 'on', setUp: false }
const REFUSED: TeamsOffer = { status: 'off' }
// Every Teams question counts, so of two answers on one computer the later question's stands.
let questions = 0
const answered = new Map<ExecutionHostId, number>()
/** Taken before asking. */
export const nextTeamsQuestion = (): number => ++questions

/** Opens or closes the gate, unless a question later than `question` was answered already. */
function noteAnswer(hostId: ExecutionHostId, question: number, view: TeamsOffer): void {
  if ((answered.get(hostId) ?? 0) > question) {
    return
  }
  answered.set(hostId, question)
  // Also when nothing changes: it ends an older question about the offer that is still out.
  offer.learn(hostId, view)
}

/** On, as far as an answer about one bot tells: only the offer says whether a teammate may set one up. */
function stillOn(hostId: ExecutionHostId): TeamsOffer {
  const known = offer.read(hostId)
  return known.status === 'on' ? known : isSharedBotHost(hostId) ? OWNER_SETS_UP : OFFERED
}

/** Asks, and lets the answer open or close the gate, unless another account signed in while it was out. */
export async function askOfTeams<T>(
  hostId: ExecutionHostId,
  ask: () => Promise<BotSlackResult<T>>,
  opensTo: (value: T) => TeamsOffer = () => stillOn(hostId)
): Promise<BotSlackResult<T>> {
  const question = nextTeamsQuestion()
  const account = hostConnectorAccount(hostId)
  const result = await ask()
  if (account !== hostConnectorAccount(hostId)) {
    return result
  }
  if (result.ok || isOff(result.error)) {
    noteAnswer(hostId, question, result.ok ? opensTo(result.value) : REFUSED)
  }
  return result
}

const offer = createConnectorHostState<TeamsOffer>({
  loading: { status: 'loading' },
  ask: async (hostId): Promise<TeamsOffer> => {
    const result = await askOfTeams(
      hostId,
      () => botTeamsCalls(hostId).offered(),
      (said) => (said?.ownerSetsUp ? OWNER_SETS_UP : OFFERED)
    )
    // A yes or a no is in the gate by now.
    return result.ok || isOff(result.error)
      ? offer.read(hostId)
      : { status: 'failed', error: result.error }
  },
  setupOf: (view) => (view.status === 'failed' ? 'unfinished' : 'done'),
  shape: () => null,
  returnUrl: () => null
})

/** A refusal for the account closes the gate for the whole computer, whichever call it came from. */
export function noteTeamsRefusal(
  hostId: ExecutionHostId,
  error: string,
  question = nextTeamsQuestion()
): void {
  if (isOff(error)) {
    noteAnswer(hostId, question, REFUSED)
  } else if (error === BOT_TEAMS_OWNER_SETS_UP) {
    noteAnswer(hostId, question, OWNER_SETS_UP)
  }
}

/** The one gate for offering Teams on a computer; `shown` false only follows it. */
export const useTeamsOffer = (hostId: ExecutionHostId, shown = true): TeamsOffer =>
  offer.useView(hostId, shown)

/** The same, for a link that came in: kept, or asked now. */
export const readTeamsOffer = (hostId: ExecutionHostId): Promise<TeamsOffer> =>
  offer.readOnShow(hostId)

async function askTeams({ hostId, id }: BotRef): Promise<BotTeamsView> {
  const known = offer.read(hostId)
  const offered = known.status === 'on' ? known : await offer.readOnShow(hostId)
  if (offered.status === 'off' || offered.status === 'failed') {
    return offered
  }
  const result = await askOfTeams(hostId, () => botTeamsCalls(hostId).state({ botId: id }))
  if (result.ok) {
    return { status: 'ready', companies: result.value.companies }
  }
  // Still on: an older refusal, which nothing is kept of.
  return isOff(result.error) && offer.read(hostId).status !== 'on'
    ? { status: 'off' }
    : { status: 'failed', error: result.error }
}

type TeamsState = ReturnType<typeof createConnectorHostState<BotTeamsView>>

function createTeamsState(bot: BotRef): TeamsState {
  let missed = 0
  const state: TeamsState = createConnectorHostState<BotTeamsView>({
    loading: LOADING,
    connector: 'teams',
    // Deleted from its own settings, it is still shown when the list changes. Not at once: React may take
    // the same state up again right away.
    onUnused: () => queueMicrotask(dropDeletedBots),
    ask: async (hostId) => {
      const last = state.read(hostId)
      const next = await askTeams(bot)
      // A few looks nobody pressed for that fail must not take the open setup's step away.
      missed =
        state.readAwait(hostId) === 'checking' &&
        next.status === 'failed' &&
        PASSING_ERRORS.has(next.error)
          ? missed + 1
          : 0
      return missed > 0 && missed < MISSED_LOOKS && last.status === 'ready' ? last : next
    },
    setupOf: (view) =>
      view.status === 'off'
        ? 'done'
        : view.status !== 'ready'
          ? 'unfinished'
          : view.companies.length === 0
            ? 'none'
            : view.companies.every(({ state: at, needsOwner }) => at === 'installed' && !needsOwner)
              ? 'done'
              : 'unfinished',
    shape: (view) =>
      view.status === 'ready'
        ? JSON.stringify(
            view.companies.map(({ companyId, state: at, needsOwner }) => [
              companyId,
              at,
              needsOwner
            ])
          )
        : null,
    returnUrl: () => null
  })
  return state
}

const states = new Map<ExecutionHostId, Map<string, TeamsState>>()
let droppingDeleted = false

/** Once a computer no longer lists a bot, nothing is kept of it. */
function dropDeletedBots(): void {
  for (const [hostId, onHost] of states) {
    for (const [id, state] of onHost) {
      if (!botsExpect(hostId, (bot) => bot.id === id) && state.release()) {
        onHost.delete(id)
      }
    }
  }
}

function stateOf(bot: BotRef): TeamsState {
  let onHost = states.get(bot.hostId)
  if (!onHost) {
    onHost = new Map()
    states.set(bot.hostId, onHost)
  }
  if (!droppingDeleted) {
    droppingDeleted = true
    subscribeToBotChanges(dropDeletedBots)
  }
  let state = onHost.get(bot.id)
  if (!state) {
    state = createTeamsState({ hostId: bot.hostId, id: bot.id })
    onHost.set(bot.id, state)
  }
  return state
}

const subscribeToNone = (): (() => void) => () => {}

export const readBotTeams = (bot: BotRef): BotTeamsView => stateOf(bot).read(bot.hostId)
export const refreshBotTeams = (bot: BotRef): Promise<BotTeamsView> =>
  stateOf(bot).refresh(bot.hostId)
/** Asks again for every bot of a computer whose Teams state some surface read. */
export const refreshHostBotTeams = (hostId: ExecutionHostId): Promise<unknown> =>
  Promise.all([...(states.get(hostId)?.values() ?? [])].map((state) => state.refresh(hostId)))

/** The bot's Teams state, asked for when shown unless kept; `shown` false only follows it. */
export function useBotTeams(bot: BotRef | null, shown = true): BotTeamsView {
  const state = bot && stateOf(bot)
  const hostId = bot?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const view = useSyncExternalStore(state?.subscribe ?? subscribeToNone, () =>
    state ? state.read(hostId) : LOADING
  )
  useEffect(() => {
    if (state && shown) {
      void state.readOnShow(hostId)
    }
  }, [state, hostId, shown])
  // A refusal another bot got closes the gate for this one's kept answer too.
  const gate = useSyncExternalStore(offer.subscribe, () => offer.read(hostId))
  return bot && gate.status === 'off' ? OFF : view
}

/** Looks again until a company's state changes, while `looking`; `step`: a new one starts a new wait.
 *  True once that ran out with nothing new. */
export function useBotTeamsWait(
  bot: BotRef,
  looking: 'making' | 'admin' | null,
  step: string | null
): boolean {
  const state = stateOf(bot)
  const { hostId } = bot
  useEffect(() => {
    if (!looking) {
      return undefined
    }
    const waitMs = looking === 'making' ? MAKING_MS : WAIT_MS
    const wait = state.awaitChange(hostId, waitMs, { slowAfterMs: OFTEN_MS })
    return () => state.stopAwaiting(hostId, wait)
  }, [state, hostId, looking, step])
  return useSyncExternalStore(state.subscribe, () => state.readAwait(hostId)) === 'unchanged'
}
