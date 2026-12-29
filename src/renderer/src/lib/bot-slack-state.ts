// Each bot's Slack app as Orca Cloud reports it, read on demand and shared by every Slack surface.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  slackTeamState,
  type ConnectorBotSlackState,
  type ConnectorBotSlackStateResponse
} from '../../../shared/connector-bot-slack-contract'
import { botSlackApps } from '../../../shared/bot-types'
import { slackOrcaWorkspace } from '../../../shared/bots/slack-orca-setup'
import { createListenerSet } from '../../../shared/collections/listener-set'
import { hostConnectorAccount, useHostConnectorAccount } from './signed-in-orca-account'
import { onBotsChanged } from './bots-changed-window-event'
import { followProviderReturn } from './browser-return-watch'
import {
  connectionReadStamp,
  isConnectionAnswerKept,
  isConnectionReadCurrent,
  type ConnectionAnswer,
  type ConnectionReadStamp,
  type ConnectionSetup
} from './connection-read-reuse'
import { botSlackCalls } from './bot-connector-host-calls'
import { botsExpect } from './bot-catalog-snapshot'
import { botRefKey, type BotRef } from './bot-hosts'

export type BotSlackView =
  | { status: 'loading' }
  | { status: 'ready'; slack: ConnectorBotSlackStateResponse }
  | { status: 'failed'; error: string; detail?: string }

export { slackTeamState }

const awaitsInstall = (slack: ConnectorBotSlackState): boolean =>
  (slack.state === 'created' && slack.oauthFailure !== 'other_user') ||
  (slack.state === 'installed' && slack.postAsPending !== undefined)

const everyTeam = (slack: ConnectorBotSlackStateResponse): ConnectorBotSlackState[] => [
  slack,
  ...(slack.teams ?? [])
]

/** Done once installed and working in every workspace the bot has. */
const setupOf = (view: BotSlackView, bot: BotRef): ConnectionSetup => {
  if (view.status !== 'ready') {
    return 'unfinished'
  }
  const teams = everyTeam(view.slack)
  const missing = botsExpect(
    bot.hostId,
    (entry) =>
      entry.id === bot.id &&
      botSlackApps(entry).some(
        ({ teamId }) => slackTeamState(view.slack, teamId).state !== 'installed'
      )
  )
  if (missing) {
    return 'unfinished'
  }
  return teams.every(({ state }) => state === 'not_created') && !slackOrcaWorkspace(view.slack)
    ? 'none'
    : teams.every(
          (team) =>
            team.state === 'installed' &&
            !team.updateNeeded &&
            !team.postAsPending &&
            !team.needsOwner
        )
      ? 'done'
      : 'unfinished'
}

const LOADING: BotSlackView = { status: 'loading' }
// How often a shown bot whose app waits for its install asks whether Slack finished it, and for how
// long; after that, and for every other shown bot, a return to Orca's window reads again at most
// every ON_FOCUS_MS, once its answer is no longer kept.
const INSTALL_POLL_MS = 3_000
const INSTALL_POLL_FOR_MS = 10 * 60_000
const ON_FOCUS_MS = 60_000

const views = new Map<string, BotSlackView>()
const latestRequest = new Map<string, number>()
const lastAsked = new Map<string, number>()
/** What the last answer said, and when it was asked for. */
const answers = new Map<string, ConnectionAnswer>()
const listeners = createListenerSet()

/** Per bot and account, so one account's answer never shows as another's. */
const readKey = (bot: BotRef): string => `${hostConnectorAccount(bot.hostId)} ${botRefKey(bot)}`

export function readBotSlack(bot: BotRef): BotSlackView {
  return views.get(readKey(bot)) ?? LOADING
}

// The newest ask still out; a surface that mounts meanwhile takes its answer instead of asking
// again, unless something changed since.
const inFlight = new Map<string, { asked: Promise<BotSlackView>; stamp: ConnectionReadStamp }>()

/**
 * Asks the cloud again; an answer to an older ask never replaces a newer one. `background` (a
 * re-read nobody clicked for): a failure keeps the last answer read as the same account, so a
 * slow or refused re-read never flickers what the bot needs.
 */
export function refreshBotSlack(bot: BotRef, background = false): Promise<BotSlackView> {
  const key = readKey(bot)
  lastAsked.set(key, Date.now())
  const stamp = connectionReadStamp(bot.hostId)
  const asked = askBotSlack(bot, stamp, background)
  const current = { asked, stamp }
  inFlight.set(key, current)
  void asked.finally(() => {
    if (inFlight.get(key) === current) {
      inFlight.delete(key)
    }
  })
  return asked
}

/** The answer still out or kept, else a new ask. */
export function readBotSlackOnDemand(bot: BotRef): Promise<BotSlackView> {
  const key = readKey(bot)
  const current = inFlight.get(key)
  if (current && isConnectionReadCurrent(current.stamp)) {
    return current.asked
  }
  return isConnectionAnswerKept(answers.get(key) ?? null, 'slack')
    ? Promise.resolve(readBotSlack(bot))
    : refreshBotSlack(bot, true)
}

async function askBotSlack(
  bot: BotRef,
  stamp: ConnectionReadStamp,
  background: boolean
): Promise<BotSlackView> {
  const key = readKey(bot)
  const request = (latestRequest.get(key) ?? 0) + 1
  latestRequest.set(key, request)
  const view = await botSlackCalls(bot.hostId)
    .state({ botId: bot.id })
    .then(
      (result): BotSlackView =>
        result.ok
          ? { status: 'ready', slack: result.value }
          : {
              status: 'failed',
              error: result.error,
              ...(result.detail ? { detail: result.detail } : {})
            },
      (): BotSlackView => ({ status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed })
    )
  const keepsLast =
    background &&
    view.status === 'failed' &&
    view.error !== BOT_SLACK_DESKTOP_ERRORS.signedOut &&
    views.get(key)?.status === 'ready'
  if (latestRequest.get(key) === request) {
    answers.set(key, { ...stamp, setup: setupOf(view, bot) })
    if (!keepsLast) {
      views.set(key, view)
      listeners.notify()
    }
  }
  return readBotSlack(bot)
}

// One sequential poll per bot however many surfaces follow it, so slow answers are never all superseded.
const polls = new Map<string, { followers: number; until: number; stop: () => void }>()

/** `returnUrl`: where Slack's page sends the browser back, so a landing there or focus reads at once. */
function follow(bot: BotRef, returnUrl: string | null): () => void {
  const key = botRefKey(bot)
  let poll = polls.get(key)
  if (!poll) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = {
      followers: 0,
      until: 0,
      stop: () => {
        clearTimeout(timer)
        returns.stop()
      }
    }
    polls.set(key, started)
    let reading = false
    let again = false
    const check = (): void => {
      // A poll stopped and restarted meanwhile is a new one; this one ends.
      if (polls.get(key) !== started) {
        return
      }
      // Ended, so a later wait (a surface shown, Set up clicked again) starts a fresh one.
      if (Date.now() >= started.until) {
        polls.delete(key)
        started.stop()
        return
      }
      // A return during a read may postdate what that read sees, so it reads again once it ends.
      if (reading) {
        again = true
        return
      }
      clearTimeout(timer)
      reading = true
      void refreshBotSlack(bot, true).then(() => {
        reading = false
        if (polls.get(key) !== started) {
          return
        }
        if (again) {
          again = false
          check()
          return
        }
        timer = setTimeout(check, returns.delay(INSTALL_POLL_MS))
      })
    }
    const returns = followProviderReturn({ returnUrl, check })
    timer = setTimeout(check, returns.delay(INSTALL_POLL_MS))
    poll = started
  }
  poll.followers += 1
  poll.until = Date.now() + INSTALL_POLL_FOR_MS
  const followed = poll
  return () => {
    followed.followers -= 1
    if (followed.followers === 0 && polls.get(key) === followed) {
      polls.delete(key)
      followed.stop()
    }
  }
}

/** Slack's OAuth page returns the browser to the connector URL its authorize link names. */
export function slackReturnUrl(authorizeUrl: string): string | null {
  try {
    return new URL(authorizeUrl).searchParams.get('redirect_uri')
  } catch {
    return null
  }
}

function readOnFocus(bot: BotRef): void {
  if (Date.now() - (lastAsked.get(readKey(bot)) ?? 0) >= ON_FOCUS_MS) {
    void readBotSlackOnDemand(bot)
  }
}

/** The bot's Slack state, asked for when shown and on returns to Orca unless kept, and never
 *  followed: for names. */
export function useBotSlackSnapshot(bot: BotRef | null): BotSlackView {
  return useShownBotSlack(useStableBotRefOrNull(bot))
}

function useShownBotSlack(ref: BotRef | null): BotSlackView {
  const account = useHostConnectorAccount(ref?.hostId)
  const view = useSyncExternalStore(listeners.subscribe, () => (ref ? readBotSlack(ref) : LOADING))
  useEffect(() => {
    if (!ref) {
      return
    }
    void readBotSlackOnDemand(ref)
    const onFocus = (): void => readOnFocus(ref)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [ref, account])
  // The owner may sign in from another window, or from Slack.
  const needsOwner =
    view.status === 'ready' &&
    everyTeam(view.slack).some((team) => team.state === 'installed' && team.needsOwner)
  useEffect(
    () =>
      ref && needsOwner
        ? onBotsChanged(() => void refreshBotSlack(ref, true), ref.hostId, {
            kinds: ['settings', 'bot']
          })
        : undefined,
    [ref, needsOwner]
  )
  return view
}

// The bot's ref, kept while its host and id stay the same, so effects follow the bot, not each re-read.
function useStableBotRefOrNull(bot: BotRef | null): BotRef | null {
  const hostId = bot?.hostId
  const id = bot?.id
  return useMemo(() => (hostId && id ? { hostId, id } : null), [hostId, id])
}

/**
 * The bot's Slack state, asked for when shown and on returns to Orca unless kept, and followed for
 * a while when its app waits for an install, or while the caller waits on one it started (a first
 * install or an update's reinstall), through failed reads too.
 */
export function useBotSlack(
  bot: BotRef | null,
  awaitInstall: boolean | ((view: BotSlackView) => boolean) = false,
  returnUrl: string | null = null,
  /** Another one follows for the whole time again. */
  attempt: object | null = null
): BotSlackView {
  const ref = useStableBotRefOrNull(bot)
  const view = useShownBotSlack(ref)
  const following =
    (typeof awaitInstall === 'function' ? awaitInstall(view) : awaitInstall) ||
    (view.status === 'ready' &&
      (everyTeam(view.slack).some(awaitsInstall) || slackOrcaWorkspace(view.slack) !== null))
  useEffect(
    () => (ref && following ? follow(ref, returnUrl) : undefined),
    [ref, following, returnUrl, attempt]
  )
  return view
}
