// Each bot's Microsoft Teams companies as Orca Cloud reports them, read on demand and shared by every
// Teams surface. `off`: the cloud doesn't list Teams for this account, so no surface shows it.
import { useEffect, useSyncExternalStore } from 'react'
import { BOT_TEAMS_OFF, type ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { botTeamsCalls } from './bot-connector-host-calls'
import { botRefKey, type BotRef } from './bot-hosts'
import { createConnectorHostState } from './connector-host-state'

export type BotTeamsView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; companies: readonly ConnectorBotTeamsCompany[] }
  | { status: 'failed'; error: string }

const LOADING: BotTeamsView = { status: 'loading' }
// An admin may answer hours later; a setup left open keeps looking, but seldom.
const WAIT_MS = 24 * 60 * 60_000
const OFTEN_MS = 60_000

async function askTeams(bot: BotRef): Promise<BotTeamsView> {
  const result = await botTeamsCalls(bot.hostId).state({ botId: bot.id })
  return result.ok
    ? { status: 'ready', companies: result.value.companies }
    : result.error === BOT_TEAMS_OFF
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
        next.error !== BOT_SLACK_DESKTOP_ERRORS.signedOut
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
