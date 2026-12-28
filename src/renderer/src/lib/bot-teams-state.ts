// Whether a computer's Orca account has Microsoft Teams, asked once for all of its bots, and then each
// bot's companies as Orca Cloud reports them. `off`: it doesn't, so no surface asks more or offers it.
import { useEffect, useSyncExternalStore } from 'react'
import { BOT_TEAMS_OFF, type ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { botTeamsCalls } from './bot-connector-host-calls'
import { botRefKey, type BotRef } from './bot-hosts'
import { createConnectorHostState } from './connector-host-state'

export type BotTeamsView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; companies: readonly ConnectorBotTeamsCompany[] }
  | { status: 'failed'; error: string }

/** `failed`: nobody can say, which is not on. */
type TeamsOffer =
  | { status: 'loading' }
  | { status: 'on' }
  | { status: 'off' }
  | { status: 'failed'; error: string }

const LOADING: BotTeamsView = { status: 'loading' }
// An admin may answer days later; a setup keeps looking as long as it is open, but seldom.
const WAIT_MS = Number.POSITIVE_INFINITY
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

const offer = createConnectorHostState<TeamsOffer>({
  loading: { status: 'loading' },
  ask: async (hostId) => {
    const result = await botTeamsCalls(hostId).offered()
    return result.ok
      ? { status: 'on' }
      : isOff(result.error)
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  },
  connector: 'teams',
  setupOf: (view) => (view.status === 'failed' ? 'unfinished' : 'done'),
  shape: () => null,
  returnUrl: () => null
})

async function askTeams({ hostId, id }: BotRef): Promise<BotTeamsView> {
  // A teammate can't ask for the owner's account; the owner's computer refuses with the same code.
  const offered: TeamsOffer = isSharedBotHost(hostId)
    ? { status: 'on' }
    : await offer.readOnShow(hostId)
  if (offered.status === 'off' || offered.status === 'failed') {
    return offered
  }
  const result = await botTeamsCalls(hostId).state({ botId: id })
  return result.ok
    ? { status: 'ready', companies: result.value.companies }
    : isOff(result.error)
      ? { status: 'off' }
      : { status: 'failed', error: result.error }
}

type TeamsState = ReturnType<typeof createConnectorHostState<BotTeamsView>>

function createTeamsState(bot: BotRef): TeamsState {
  const state: TeamsState = createConnectorHostState<BotTeamsView>({
    loading: LOADING,
    connector: 'teams',
    ask: async (hostId) => {
      const last = state.read(hostId)
      const next = await askTeams(bot)
      // A look nobody pressed for that fails must not take the open setup's step away.
      const looking = state.readAwait(hostId) === 'checking'
      return looking &&
        last.status === 'ready' &&
        next.status === 'failed' &&
        PASSING_ERRORS.has(next.error)
        ? last
        : next
    },
    setupOf: (view) =>
      view.status === 'off'
        ? 'done'
        : view.status !== 'ready'
          ? 'unfinished'
          : view.companies.length === 0
            ? 'none'
            : view.companies.every(({ state: at }) => at === 'installed')
              ? 'done'
              : 'unfinished',
    shape: (view) =>
      view.status === 'ready'
        ? JSON.stringify(view.companies.map(({ companyId, state: at }) => [companyId, at]))
        : null,
    returnUrl: () => null
  })
  return state
}

const states = new Map<string, TeamsState>()

function stateOf(bot: BotRef): TeamsState {
  const key = botRefKey(bot)
  let state = states.get(key)
  if (!state) {
    state = createTeamsState({ hostId: bot.hostId, id: bot.id })
    states.set(key, state)
  }
  return state
}

const subscribeToNone = (): (() => void) => () => {}

export const refreshBotTeams = (bot: BotRef): Promise<BotTeamsView> =>
  stateOf(bot).refresh(bot.hostId)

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
  return view
}

/** Looks again until a company's state changes, while `looking`; `step`: a new one starts a new wait. */
export function useBotTeamsWait(bot: BotRef, looking: boolean, step: string | null): void {
  const state = stateOf(bot)
  const { hostId } = bot
  useEffect(() => {
    if (!looking) {
      return undefined
    }
    const wait = state.awaitChange(hostId, WAIT_MS, { slowAfterMs: OFTEN_MS })
    return () => state.stopAwaiting(hostId, wait)
  }, [state, hostId, looking, step])
}
