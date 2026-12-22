// Each bot's Slack app as Orca Cloud reports it, read on demand and shared by every Slack surface.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  slackTeamState,
  type ConnectorBotSlackState,
  type ConnectorBotSlackStateResponse
} from '../../../shared/connector-bot-slack-contract'
import { hostConnectorAccount } from './signed-in-orca-account'
import { followProviderReturn } from './browser-return-watch'
import { connectorReads, type ConnectionReadStamp } from './connection-read-reuse'
import { botSlackCalls } from './bot-connector-host-calls'
import { botRefKey, type BotRef } from './bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'

export type BotSlackView =
  | { status: 'loading' }
  | { status: 'ready'; slack: ConnectorBotSlackStateResponse }
  | { status: 'failed'; error: string; detail?: string }

export { slackTeamState }

const awaitsInstall = (slack: ConnectorBotSlackState): boolean =>
  (slack.state === 'created' && slack.oauthFailure !== 'other_user') ||
  (slack.state === 'installed' && slack.postAsPending !== undefined)

/** A setup under way or left halfway may finish in Slack any moment. */
const unfinished = (slack: ConnectorBotSlackState): boolean =>
  (slack.state !== 'not_created' && slack.state !== 'installed') || awaitsInstall(slack)

const everyTeam = (slack: ConnectorBotSlackStateResponse): ConnectorBotSlackState[] => [
  slack,
  ...(slack.teams ?? [])
]

const LOADING: BotSlackView = { status: 'loading' }
// How often a shown bot whose app waits for its install asks whether Slack finished it, and for how
// long; after that, and for every other shown bot, a return to Orca's window reads again at most
// every ON_FOCUS_MS, once its answer is no longer one to show again (`connectorReads`).
const INSTALL_POLL_MS = 3_000
const INSTALL_POLL_FOR_MS = 10 * 60_000
const ON_FOCUS_MS = 60_000

const views = new Map<string, BotSlackView>()
const latestRequest = new Map<string, number>()
const lastAsked = new Map<string, number>()
const listeners = new Set<() => void>()

// Per bot, the account its answer was read as, and its stamp when it is one to show again unasked.
const readAs = new Map<string, string | null>()
const reusable = new Map<string, ConnectionReadStamp>()

/** The last answer read as the current account; another account's never shows. */
export function readBotSlack(bot: BotRef): BotSlackView {
  const key = botRefKey(bot)
  const view = views.get(key)
  return view && readAs.get(key) === hostConnectorAccount(bot.hostId) ? view : LOADING
}

// Per bot, the newest ask still out; a surface that mounts meanwhile takes its answer instead of
// asking again, unless something changed since.
const inFlight = new Map<string, { asked: Promise<BotSlackView>; stamp: ConnectionReadStamp }>()

/**
 * Asks the cloud again; an answer to an older ask never replaces a newer one. `background` (a
 * re-read nobody clicked for): a failure keeps the last answer read as the same account, so a
 * slow or refused re-read never flickers what the bot needs.
 */
export function refreshBotSlack(bot: BotRef, background = false): Promise<BotSlackView> {
  const key = botRefKey(bot)
  lastAsked.set(key, Date.now())
  const stamp = connectorReads.stamp(bot.hostId)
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

/** The answer still out or still good, else a new ask. */
export function readBotSlackOnDemand(bot: BotRef): Promise<BotSlackView> {
  const key = botRefKey(bot)
  const current = inFlight.get(key)
  if (current && connectorReads.isCurrent(current.stamp)) {
    return current.asked
  }
  return connectorReads.reusableFor(reusable.get(key)) > 0
    ? Promise.resolve(readBotSlack(bot))
    : refreshBotSlack(bot, true)
}

async function askBotSlack(
  bot: BotRef,
  stamp: ConnectionReadStamp,
  background: boolean
): Promise<BotSlackView> {
  const key = botRefKey(bot)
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
  const kept =
    background &&
    view.status === 'failed' &&
    view.error !== BOT_SLACK_DESKTOP_ERRORS.signedOut &&
    views.get(key)?.status === 'ready' &&
    readAs.get(key) === stamp.account
  if (latestRequest.get(key) === request) {
    if (view.status === 'ready' && !everyTeam(view.slack).some(unfinished)) {
      reusable.set(key, stamp)
    } else {
      reusable.delete(key)
    }
    if (!kept) {
      views.set(key, view)
      readAs.set(key, stamp.account)
      listeners.forEach((listener) => listener())
    }
  }
  return readBotSlack(bot)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// One sequential poll per bot however many surfaces follow it, so slow answers are never all superseded.
const polls = new Map<string, { followers: number; stop: () => void }>()

/** `returnUrl`: where Slack's page sends the browser back, so a landing there or focus reads at once. */
function follow(bot: BotRef, returnUrl: string | null): () => void {
  const key = botRefKey(bot)
  let poll = polls.get(key)
  if (!poll) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = {
      followers: 0,
      stop: () => {
        clearTimeout(timer)
        returns.stop()
      }
    }
    polls.set(key, started)
    const until = Date.now() + INSTALL_POLL_FOR_MS
    let reading = false
    let again = false
    const check = (): void => {
      // A poll stopped and restarted meanwhile is a new one; this one ends.
      if (polls.get(key) !== started) {
        return
      }
      // Ended, so a later wait (a surface shown, Set up clicked again) starts a fresh one.
      if (Date.now() >= until) {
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
  if (Date.now() - (lastAsked.get(botRefKey(bot)) ?? 0) >= ON_FOCUS_MS) {
    void readBotSlackOnDemand(bot)
  }
}

/** The bot's Slack state, asked for when shown and on returns to Orca, never followed: for names. */
export function useBotSlackSnapshot(bot: BotRef | null): BotSlackView {
  return useShownBotSlack(useStableBotRefOrNull(bot))
}

function useShownBotSlack(ref: BotRef | null): BotSlackView {
  const view = useSyncExternalStore(subscribe, () => (ref ? readBotSlack(ref) : LOADING))
  useEffect(() => {
    if (!ref) {
      return
    }
    void readBotSlackOnDemand(ref)
    const onFocus = (): void => readOnFocus(ref)
    window.addEventListener('focus', onFocus)
    const stopAccount = connectorReads.onAccountChange(() => {
      listeners.forEach((listener) => listener())
      if (ref.hostId === LOCAL_EXECUTION_HOST_ID) {
        void readBotSlackOnDemand(ref)
      }
    })
    return () => {
      window.removeEventListener('focus', onFocus)
      stopAccount()
    }
  }, [ref])
  return view
}

// The bot's ref, kept while its host and id stay the same, so effects follow the bot, not each re-read.
function useStableBotRefOrNull(bot: BotRef | null): BotRef | null {
  const hostId = bot?.hostId
  const id = bot?.id
  return useMemo(() => (hostId && id ? { hostId, id } : null), [hostId, id])
}

/**
 * The bot's Slack state, asked for when shown and on returns to Orca, and followed for a while
 * when its app waits for an install, or while the caller waits on one it started (a first install
 * or an update's reinstall), through failed reads too.
 */
export function useBotSlack(
  bot: BotRef | null,
  awaitInstall: boolean | ((view: BotSlackView) => boolean) = false,
  returnUrl: string | null = null
): BotSlackView {
  const ref = useStableBotRefOrNull(bot)
  const view = useShownBotSlack(ref)
  const following =
    (typeof awaitInstall === 'function' ? awaitInstall(view) : awaitInstall) ||
    (view.status === 'ready' && everyTeam(view.slack).some(awaitsInstall))
  useEffect(
    () => (ref && following ? follow(ref, returnUrl) : undefined),
    [ref, following, returnUrl]
  )
  return view
}
