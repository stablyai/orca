// @protected-copy: drawn inside the security-surface setup dialog
// One run of "Add <bot> to Slack": its steps from the cloud's state, Slack's install page, and the
// token form; the dialog draws them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { openBotHostPageOrSay } from '@/lib/bot-host-page'
import { refreshBotSlack, slackReturnUrl, type BotSlackView } from '@/lib/bot-slack-state'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  type BotSlackResult,
  type ConnectorBotSlackAppResponse
} from '../../../../../shared/connector-bot-slack-contract'
import { CONNECT_ACCOUNT_CHANGED } from '../../../../../shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { botSlackErrorMessage } from './bot-slack-copy'
import { useBotHostLabel } from '../use-bot-host-label'
import { slackSetupShownStep, useSlackApprovalOutcome } from './slack-setup-shown-step'
import { slackAppMadeIn } from './slack-setup-teams'
import {
  slackInstallLink as installLink,
  useSlackLinkExpired,
  type SlackInstallLink
} from './slack-install-link'
import { initialSlackSetupStep, type BotSlackSetupStep } from './slack-setup-step'
import { openedKey, openedSlackPages, type OpenedSlackPage } from './slack-opened-pages'

/** One open of the dialog, compared by identity. */
type SetupMount = { readonly openedAt: number; started: boolean }

/** `teamId`: finish or update the bot's app in that workspace; none: its first, or another one. */
export function useBotSlackSetup(
  bot: Bot,
  teamId: string | undefined,
  /** Slack's page opened in Orca's browser, behind the dialog. */
  onStepAside?: () => void
): {
  step: BotSlackSetupStep
  view: BotSlackView
  /** Check state again, on Try again or on recovery from an outage. */
  retry: (teamId?: string, handOff?: boolean) => Promise<void>
  setUp: (teamId: string, sharedAccountId?: string) => Promise<void>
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

  // A dismissed or replaced dialog never opens Slack when a slow answer lands.
  const mounted = useRef<SetupMount | null>(null)
  useEffect(() => {
    const mount: SetupMount = { openedAt: Date.now(), started: false }
    mounted.current = mount
    return () => {
      mounted.current = null
    }
  }, [])

  const remember = useCallback(
    (teamId: string, link: SlackInstallLink): OpenedSlackPage => {
      const opened = { returnUrl: slackReturnUrl(link.authorizeUrl), link }
      openedSlackPages.set(openedKey(bot, teamId), opened)
      return opened
    },
    [bot]
  )
  const wait = useCallback(
    (teamId: string, link: SlackInstallLink, copied: boolean) =>
      setStep({ kind: 'waiting', teamId, ...remember(teamId, link), copied }),
    [remember]
  )

  // Slack's page on the bot's computer; stays on the step when nothing there could open it.
  const openOnHost = useCallback(
    (teamId: string, link: SlackInstallLink): boolean => {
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
    async (teamId: string, link: SlackInstallLink, mount: SetupMount | null, openNow = false) => {
      // The wait reads this attempt's state, never the last one's refusal.
      const fresh = refreshBotSlack(bot)
      const current = (): boolean => mount !== null && mounted.current === mount
      if (!current()) {
        return
      }
      if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
        // Remembered at once: stepping aside mounts the flow anew, which must not open Slack again.
        remember(teamId, link)
        if (
          openBotHostPageOrSay(bot.hostId, link.authorizeUrl, { bot, local: 'system' }) ===
          'orca-browser'
        ) {
          onStepAside?.()
        }
      }
      await fresh
      if (!current()) {
        return
      }
      if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
        wait(teamId, link, false)
      } else if (!openNow || !openOnHost(teamId, link)) {
        setStep({ kind: 'ready', teamId, link })
      }
    },
    [bot, onStepAside, remember, wait, openOnHost]
  )

  const setUp = useCallback(
    // `mount` is the one the action began in.
    async (teamId: string, mount: SetupMount | null, openNow = false, sharedAccountId?: string) => {
      if (mount === null || mounted.current !== mount) {
        return
      }
      setStep({ kind: 'setting-up' })
      const host = botSlackCalls(bot.hostId)
      const result = sharedAccountId
        ? await host.setUpAppForAccount({
            botId: bot.id,
            teamId,
            expectedAccountId: sharedAccountId
          })
        : await host.setUpApp({ botId: bot.id, teamId })
      if (result.ok) {
        await install(teamId, installLink(result.value), mount, openNow)
        return
      }
      if (sharedAccountId && result.error === CONNECT_ACCOUNT_CHANGED) {
        void refreshBotHostOrcaAccount(bot.hostId, { fresh: true })
        setStep({ kind: 'token', reconnect: false, error: null })
        return
      }
      if (result.error !== 'grant_expired') {
        setStep({
          kind: 'failed',
          code: result.error,
          // Rediscover a desktop workspace after a failure so it cannot become an unguarded retry.
          teamId: sharedAccountId ? undefined : teamId,
          detail: result.detail
        })
        return
      }
      // A token lapsed only where this bot's app was made with one; other bots' workspaces may
      // have none saved under this account.
      const unsure = slackAppMadeIn(bot, teamId) ? {} : { unsure: true as const }
      setStep({ kind: 'token', reconnect: true, error: null, teamId, ...unsure })
    },
    [bot, install]
  )

  const handOff = useCallback(
    // `mount` is the one the action began in.
    async (teamId: string, mount: SetupMount | null) => {
      if (mount === null || mounted.current !== mount) {
        return
      }
      setStep({ kind: 'setting-up', handOff: true })
      const host = botSlackCalls(bot.hostId)
      const code = await host.handOff({ botId: bot.id, teamId })
      // Spent by this desktop's own Orca account, from this window only.
      // A rejected bridge call is a plain failure, so the spinner always ends.
      const app = code.ok
        ? await window.api.slackHandOff
            .redeem({ code: code.value.code })
            .catch((): BotSlackResult<ConnectorBotSlackAppResponse> => ({
              ok: false,
              error: BOT_SLACK_DESKTOP_ERRORS.failed
            }))
        : code
      if (!app.ok) {
        // Installed meanwhile (by anyone): the dialog shows it, with who can ask.
        if (app.error === 'already_installed') {
          void refreshBotSlack(bot)
          setStep({ kind: 'installed', teamId })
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
                local: code.ok || undefined,
                detail: app.detail
              }
        )
        return
      }
      // The host records the app as its own cloud reads it; the install goes on either way.
      await host.adoptApp({ botId: bot.id, teamId })
      await install(teamId, installLink(app.value), mount)
    },
    [bot, install]
  )

  // `resume`: after an outage, that workspace's state is read again, never a fresh pick or a stale link.
  const start = useCallback(
    async (resume?: string, viaHandOff?: boolean) => {
      const mount = mounted.current
      setStep({ kind: 'checking' })
      const view = await refreshBotSlack(bot)
      if (mount === null || mounted.current !== mount) {
        return
      }
      if (view.status !== 'ready') {
        setStep({ kind: 'failed', code: view.status === 'failed' ? view.error : '' })
        return
      }
      const initial = await initialSlackSetupStep(bot, view.slack, teamId, resume, viaHandOff)
      if (mounted.current === mount) {
        setStep(initial)
      }
    },
    [bot, teamId]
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
    [step, bot.hostId, hostName, setUp, handOff]
  )

  const approve = useCallback(() => {
    if ((step.kind === 'ready' || step.kind === 'waiting') && step.link) {
      openOnHost(step.teamId, step.link)
    }
  }, [step, openOnHost])

  const copyLink = useCallback(
    async (byHand = false) => {
      if ((step.kind === 'ready' || step.kind === 'waiting') && step.link) {
        if (!byHand) {
          await window.api.ui.writeClipboardText(step.link.authorizeUrl)
        }
        // A new link got meanwhile stays: the copied one is no longer the attempt on screen.
        const now = latestStep.current
        if ((now.kind === 'ready' || now.kind === 'waiting') && now.link === step.link) {
          wait(step.teamId, step.link, true)
        }
      }
    },
    [step, wait]
  )

  const linkStep = step.kind === 'waiting' || step.kind === 'ready' ? step : null
  const expired = useSlackLinkExpired(linkStep?.link?.expiresAt ?? null)
  const { installed, otherUser, uncertain, view } = useSlackApprovalOutcome(
    bot,
    step.kind === 'prepare' ? step.teamId : (linkStep?.teamId ?? null),
    linkStep !== null && !expired,
    step.kind === 'waiting' ? step.returnUrl : null
  )
  // One object per outcome: callers keep the shown step across renders (the outage hook's state).
  const shown = useMemo(
    () => slackSetupShownStep(step, { installed, otherUser, uncertain, expired }),
    [step, installed, otherUser, uncertain, expired]
  )

  // A bot refresh can replace the object; only the dialog mount starts another read.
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
    setUp: (setupTeam: string, sharedAccountId?: string) =>
      setUp(setupTeam, mounted.current, false, sharedAccountId),
    handOff: (handOffTeam: string) => handOff(handOffTeam, mounted.current),
    submitToken,
    pasteToken,
    approve,
    openNewLink: (newLinkTeam: string) => setUp(newLinkTeam, mounted.current, true),
    copyLink
  }
}
