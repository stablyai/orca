// @protected-copy: drawn inside the security-surface setup dialog
// One run of "Add <bot> to Slack": its steps from the cloud's state, Slack's install page, and the
// token form; the dialog draws them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { openBotHostPageOrSay } from '@/lib/bot-host-page'
import {
  refreshBotSlack,
  requestBotSlack,
  slackReturnUrl,
  slackTeamState,
  useBotSlackSnapshot,
  useFollowBotSlack,
  type BotSlackView
} from '@/lib/bot-slack-state'
import { useStableBotRef } from '@/lib/bot-hosts'
import { hostConnectorAccount } from '@/lib/signed-in-orca-account'
import { botSlackApps, type Bot } from '../../../../../shared/bot-types'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  type ConnectorBotSlackAppResponse
} from '../../../../../shared/connector-bot-slack-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { botSlackErrorMessage } from './bot-slack-copy'
import { useBotHostLabel } from '../use-bot-host-label'
import { slackApprovalOutcome, slackSetupShownStep } from './slack-setup-shown-step'
import { otherSlackTeams } from '../../../../../shared/bots/bot-slack-setup-teams'
import { hostBots, setupTeams, slackAppMadeIn } from './slack-setup-teams'
import { slackInstallLink, useSlackLinkExpired } from './slack-install-link'
import type { BotSlackSetupStep, SlackSetupLink } from './slack-setup-step'
import { openedKey, openedSlackPages, type OpenedSlackPage } from './slack-opened-pages'

/** One open of the dialog; compared by identity. `started`: its setup ran, which it does once. */
type SetupMount = { readonly openedAt: number; started: boolean }

/** `teamId`: finish or update the bot's app in that workspace; none: its first, or another one. */
export function useBotSlackSetup(
  bot: Bot,
  teamId: string | undefined,
  account: string | null,
  /** Slack's page opened in Orca's browser, behind the dialog. */
  onStepAside?: () => void
): {
  step: BotSlackSetupStep
  view: BotSlackView
  /** Setup again, on the owner's Try again. */
  retry: (teamId?: string, handOff?: boolean) => Promise<void>
  setUp: (teamId: string, mount?: SetupMount | null) => Promise<void>
  /** This desktop's own Orca account creates the app with its token for `teamId`. */
  handOff: (teamId: string) => Promise<void>
  submitToken: (token: string) => Promise<void>
  /** The token form; `teamId`: the workspace whose saved token Slack refused. */
  pasteToken: (teamId?: string, mine?: boolean) => void
  /** A paired computer's bot: opens Slack's page on that computer. */
  approve: () => void
  /** A paired computer's bot: a fresh link for `teamId`, opened on that computer at once. */
  openNewLink: (teamId: string) => Promise<void>
  /** A paired computer's bot: the link, for approving in another browser. */
  /** `byHand`: already copied from the field, so only the dialog waits. */
  copyLink: (byHand?: boolean) => Promise<void>
} {
  // Subscribed so the host's bot list is read when setup starts.
  useBots()
  const hostName = useBotHostLabel(bot.hostId)
  const [step, setStep] = useState<BotSlackSetupStep>({ kind: 'checking' })
  // The step now, for an async action that must not overwrite a newer one.
  const latestStep = useRef(step)
  useEffect(() => void (latestStep.current = step))

  // A dismissed dialog never goes on to open Slack when a slow answer lands, nor does a mount that
  // was replaced (StrictMode mounts twice, each starting setup).
  const mounted = useRef<SetupMount | null>(null)
  useEffect(() => {
    const mount: SetupMount = { openedAt: Date.now(), started: false }
    mounted.current = mount
    return () => {
      mounted.current = null
    }
  }, [])
  const isCurrent = useCallback(
    (mount: SetupMount | null): boolean =>
      mount !== null && mounted.current === mount && hostConnectorAccount(bot.hostId) === account,
    [bot.hostId, account]
  )

  const remember = useCallback(
    (teamId: string, link: SlackSetupLink): OpenedSlackPage => {
      const opened = { returnUrl: slackReturnUrl(link.authorizeUrl), link }
      openedSlackPages.set(openedKey(bot, teamId), opened)
      return opened
    },
    [bot]
  )
  const wait = useCallback(
    (teamId: string, link: SlackSetupLink, copied: boolean) =>
      setStep({ kind: 'waiting', teamId, ...remember(teamId, link), copied }),
    [remember]
  )

  // Slack's page on the bot's computer; stays on the step when nothing there could open it.
  const openOnHost = useCallback(
    (teamId: string, link: SlackSetupLink): boolean => {
      const opened = openBotHostPageOrSay(bot.hostId, link.authorizeUrl, { bot, local: 'system' })
      if (opened === 'unrouted') {
        return false
      }
      wait(teamId, link, false)
      if (opened === 'orca-browser') {
        onStepAside?.()
      }
      return true
    },
    [bot, wait, onStepAside]
  )

  // This computer's own bots open Slack's page at once, as before. A paired computer's wait for
  // Open Slack, so Copy link stays in reach before the dialog folds into the pill, unless the
  // owner already asked to open it.
  const install = useCallback(
    async (
      teamId: string,
      app: ConnectorBotSlackAppResponse,
      mount: SetupMount | null,
      openNow = false
    ) => {
      // The new link clears any earlier refusal. Wait for status read after it was issued.
      const fresh = requestBotSlack(bot)
      if (!isCurrent(mount)) {
        return
      }
      const link = {
        ...slackInstallLink(app),
        appId: app.appId,
        account: fresh.account,
        since: fresh.request
      }
      if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
        openOnHost(teamId, link)
        return
      }
      await fresh.asked
      if (!isCurrent(mount)) {
        return
      }
      if (!openNow || !openOnHost(teamId, link)) {
        setStep({ kind: 'ready', teamId, link })
      }
    },
    [bot, isCurrent, openOnHost]
  )

  const setUp = useCallback(
    // `mount` is the one the action began in.
    async (teamId: string, mount = mounted.current, openNow = false) => {
      setStep({ kind: 'setting-up' })
      const result = await botSlackCalls(bot.hostId).setUpApp({
        botId: bot.id,
        teamId
      })
      if (result.ok) {
        await install(teamId, result.value, mount, openNow)
        return
      }
      if (!isCurrent(mount)) {
        return
      }
      if (result.error !== 'grant_expired') {
        setStep({ kind: 'failed', code: result.error, teamId })
        return
      }
      // A token lapsed only where this bot's app was made with one; other bots' workspaces may
      // have none saved under this account.
      const unsure = slackAppMadeIn(bot, teamId) ? {} : { unsure: true as const }
      setStep({ kind: 'token', reconnect: true, error: null, teamId, ...unsure })
    },
    [bot, install, isCurrent]
  )

  const handOff = useCallback(
    // `mount` is the one the action began in.
    async (teamId: string, mount: SetupMount | null) => {
      setStep({ kind: 'setting-up', handOff: true })
      const host = botSlackCalls(bot.hostId)
      const code = await host.handOff({ botId: bot.id, teamId })
      // Spent by this desktop's own Orca account, from this window only.
      // A rejected bridge call is a plain failure, so the spinner always ends.
      const app = code.ok
        ? await window.api.slackHandOff
            .redeem({ code: code.value.code })
            .catch(() => ({ ok: false as const, error: BOT_SLACK_DESKTOP_ERRORS.failed }))
        : code
      if (!app.ok) {
        // Installed meanwhile (by anyone): the dialog shows it, with who can ask.
        if (app.error === 'already_installed') {
          void refreshBotSlack(bot)
          if (!isCurrent(mount)) {
            return
          }
          setStep({ kind: 'installed', teamId })
          return
        }
        if (!isCurrent(mount)) {
          return
        }
        // The server turned out to be on this desktop's own account: today's paste flow.
        if (app.error === 'same_account') {
          setStep({ kind: 'token', reconnect: false, error: null })
          return
        }
        setStep(
          app.error === 'grant_expired' && code.ok
            ? { kind: 'token', reconnect: true, error: null, teamId, mine: true }
            : {
                kind: 'failed',
                code: app.error,
                teamId,
                handOff: true,
                local: code.ok || undefined
              }
        )
        return
      }
      // The host records the app as its own cloud reads it; the install goes on either way.
      await host.adoptApp({ botId: bot.id, teamId })
      await install(teamId, app.value, mount)
    },
    [bot, install, isCurrent]
  )

  // `resume`: after an outage, that workspace's state is read again, never a fresh pick or a stale link.
  const start = useCallback(
    async (resume?: string, viaHandOff?: boolean) => {
      const mount = mounted.current
      setStep({ kind: 'checking' })
      const view = await refreshBotSlack(bot)
      if (!isCurrent(mount)) {
        return
      }
      if (view.status !== 'ready' || view.account !== account) {
        setStep({ kind: 'failed', code: view.status === 'failed' ? view.error : '' })
        return
      }
      // Opened from Add a connector on a bot already in Slack: another workspace.
      if (resume === undefined && teamId === undefined && botSlackApps(bot).length > 0) {
        const teamIds = otherSlackTeams(hostBots(bot), bot)
        return setStep(
          teamIds.length > 0
            ? { kind: 'pick', teamIds }
            : { kind: 'token', reconnect: false, error: null }
        )
      }
      const slack = slackTeamState(view.slack, resume ?? teamId)
      if (!resume && (slack.state === 'created' || slack.state === 'installed')) {
        const opened = openedSlackPages.get(openedKey(bot, slack.teamId))
        if (opened?.link.account === account && opened.link.appId === slack.appId) {
          return setStep({ kind: 'waiting', teamId: slack.teamId, ...opened, copied: false })
        }
      }
      switch (slack.state) {
        // An app whose manifest is out of date gets the new one, then Slack's page for the new scopes.
        // One that only predates optional permissions is opened here for nothing else: the same path.
        case 'installed':
          return slack.updateNeeded || slack.updateAvailable
            ? await setUp(slack.teamId, mount)
            : setStep({ kind: 'installed', teamId: slack.teamId })
        // The dialog opens on the owner's own click, so an app made earlier (or kept by a removal)
        // goes straight on to Slack's install page with a fresh attempt.
        case 'created':
          return await (viaHandOff ? handOff : setUp)(slack.teamId, mount)
        case 'uncertain':
          return setStep({ kind: 'uncertain', teamId: slack.teamId })
        case 'grant_expired':
          return setStep({ kind: 'token', reconnect: true, error: null, teamId: slack.teamId })
        case 'not_created': {
          const knownTeams = setupTeams(bot, resume ?? teamId)
          // More than one workspace on this computer: the owner picks, never the latest by default.
          if (knownTeams.length > 1) {
            return setStep({ kind: 'pick', teamIds: knownTeams })
          }
          const knownTeam = knownTeams[0]
          return knownTeam
            ? await (viaHandOff && resume ? handOff : setUp)(knownTeam, mount)
            : setStep({ kind: 'token', reconnect: false, error: null })
        }
      }
    },
    [bot, teamId, account, setUp, handOff, isCurrent]
  )

  const submitToken = useCallback(
    async (refreshToken: string) => {
      if (step.kind !== 'token') {
        return
      }
      const { reconnect, mine } = step
      const mount = mounted.current
      setStep({ kind: 'setting-up', handOff: mine })
      // This desktop's own token goes to its own account; otherwise to the bot's host's, as before.
      const grant = await botSlackCalls(mine ? LOCAL_EXECUTION_HOST_ID : bot.hostId).saveGrant({
        refreshToken
      })
      if (!isCurrent(mount)) {
        return
      }
      if (!grant.ok) {
        setStep({
          kind: 'token',
          reconnect,
          error: botSlackErrorMessage(grant.error, mine ? null : hostName),
          ...(step.teamId ? { teamId: step.teamId } : {}),
          ...(mine ? { mine } : {}),
          ...(step.unsure ? { unsure: step.unsure } : {})
        })
        return
      }
      await (mine ? handOff : setUp)(grant.value.teamId, mount)
    },
    [step, bot.hostId, hostName, setUp, handOff, isCurrent]
  )

  const approve = useCallback(() => {
    if ((step.kind === 'ready' || step.kind === 'waiting') && isCurrent(mounted.current)) {
      openOnHost(step.teamId, step.link)
    }
  }, [step, openOnHost, isCurrent])

  const copyLink = useCallback(
    async (byHand = false) => {
      if (step.kind === 'ready' || step.kind === 'waiting') {
        const mount = mounted.current
        if (!byHand) {
          await window.api.ui.writeClipboardText(step.link.authorizeUrl)
        }
        // A new link got meanwhile stays: the copied one is no longer the attempt on screen.
        const now = latestStep.current
        if (
          isCurrent(mount) &&
          (now.kind === 'ready' || now.kind === 'waiting') &&
          now.link === step.link
        ) {
          wait(step.teamId, step.link, true)
        }
      }
    },
    [step, wait, isCurrent]
  )

  const linkStep = step.kind === 'waiting' || step.kind === 'ready' ? step : null
  const expired = useSlackLinkExpired(linkStep?.link.expiresAt ?? null)
  const ref = useStableBotRef(bot)
  const view = useBotSlackSnapshot(ref)
  // Even after expiry, a matching approval that has landed wins.
  const { installed, otherUser } = linkStep
    ? slackApprovalOutcome(view, linkStep.teamId, linkStep.link, account)
    : { installed: false, otherUser: false }
  useFollowBotSlack(
    ref,
    view,
    linkStep !== null && !expired && !installed && !otherUser,
    step.kind === 'waiting' ? step.returnUrl : null
  )
  // One object per outcome: callers keep the shown step across renders (the outage hook's state).
  const shown = useMemo(
    () => slackSetupShownStep(step, { installed, otherUser, expired }),
    [step, installed, otherUser, expired]
  )

  // Once per open: a bot re-read while setup runs (each refresh does) is a new object and a new
  // `start`, and running it again would open Slack again while the update still waits.
  useEffect(() => {
    const mount = mounted.current
    if (mount && !mount.started) {
      mount.started = true
      void start()
    }
  }, [start])

  const pasteToken = useCallback(
    (lapsed?: string, mine?: boolean) =>
      setStep({ kind: 'token', reconnect: Boolean(lapsed), error: null, teamId: lapsed, mine }),
    []
  )
  return {
    step: shown,
    view,
    retry: start,
    setUp,
    handOff: (handOffTeam: string) => handOff(handOffTeam, mounted.current),
    submitToken,
    pasteToken,
    approve,
    openNewLink: (newLinkTeam: string) => setUp(newLinkTeam, mounted.current, true),
    copyLink
  }
}
