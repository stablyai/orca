// @protected-copy: drawn inside the security-surface setup dialog
// One run of "Add <bot> to Slack": its steps from the cloud's state, Slack's install page, and the
// token form; the dialog draws them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { openConnectorPageByDefault } from '@/lib/bots/connectors/connector-page-browser-open'
import type { ConnectorBrowser } from '@/lib/bots/connectors/connector-page-browser-policy'
import {
  readBotSlack,
  refreshBotSlack,
  slackReturnUrl
} from '@/lib/bots/connectors/bot-slack-state'
import type { Bot } from '#shared/bot-types'
import { CONNECT_ACCOUNT_CHANGED } from '#shared/connectors/connector-cloud-contract'
import {
  onePressAtATime,
  settleSlackSetup,
  slackOrcaOpened,
  type SlackOrcaStep
} from '#shared/bots/slack-orca-setup'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { botSlackErrorMessage } from './bot-slack-copy'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { slackSetupShownStep, useSlackApprovalOutcome } from './slack-setup-shown-step'
import { useSlackLinkCopy } from './use-slack-link-copy'
import { handOffSlackApp } from './slack-hand-off-request'
import { useDesktopSlackTeamNames } from './slack-setup-teams'
import {
  slackInstallLink as installLink,
  useSlackLinkExpired,
  type SlackInstallLink
} from './slack-install-link'
import {
  initialSlackSetupStep,
  refusedSlackSetupStep,
  type SetupMount,
  type SlackSetUpOptions,
  type BotSlackSetupStep
} from './slack-setup-step'
import { openedKey, openedSlackPages, type OpenedSlackPage } from './slack-opened-pages'

/** `teamId`: finish or update the bot's app in that workspace; none: its first, or another one. */
export function useBotSlackSetup(
  bot: Bot,
  teamId: string | undefined,
  /** Slack's page opened in Orca's browser, behind the dialog. */
  onStepAside?: () => void,
  returningToTokenForm = false
) {
  // Subscribed so the host's bot list is read when setup starts.
  useBots()
  const hostName = useBotHostLabel(bot.hostId)
  const [step, setStep] = useState<BotSlackSetupStep>({ kind: 'checking' })
  const [press] = useState(onePressAtATime)
  // A dismissed or replaced dialog never opens Slack when a slow answer lands.
  const mounted = useRef<SetupMount | null>(null)
  useLayoutEffect(() => {
    const mount: SetupMount = {
      openedAt: Date.now(),
      admission: new AbortController(),
      started: false
    }
    mounted.current = mount
    return () => {
      mount.admission.abort()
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

  // This computer's own bots open Slack's page at once, as before. A paired computer's wait for
  // the owner to pick a browser, so Copy link stays in reach before the dialog folds into the pill.
  const install = useCallback(
    async (teamId: string, link: SlackInstallLink, mount: SetupMount | null) => {
      // The wait reads this attempt's state, never the last one's refusal.
      const fresh = refreshBotSlack(bot)
      const current = (): boolean => mount !== null && mounted.current === mount
      if (!current()) {
        return
      }
      const opened =
        bot.hostId === LOCAL_EXECUTION_HOST_ID
          ? await openConnectorPageByDefault('cloud', bot, link.authorizeUrl, {
              signal: mount?.admission.signal
            })
          : false
      await fresh
      if (!current()) {
        return
      }
      if (opened) {
        wait(teamId, link, false)
      } else {
        setStep({ kind: 'ready', teamId, link })
      }
    },
    [bot, wait]
  )

  // `open`: false shows the step with its link still to open.
  const showOrca = useCallback(
    async (step: SlackOrcaStep, mount: SetupMount, open: boolean) => {
      const { signal } = mount.admission
      if (mounted.current === mount) {
        setStep({ ...step, busy: true })
      }
      const opened =
        open &&
        step.link !== null &&
        (await openConnectorPageByDefault('cloud', bot, step.link.authorizeUrl, { signal }))
      await refreshBotSlack(bot)
      if (mounted.current === mount) {
        setStep(open ? slackOrcaOpened(step, opened) : step)
      }
    },
    [bot]
  )

  const setUp = useCallback(
    // `mount` is the one the action began in.
    // `only`: this bot's own approval in Slack, not one through Orca. `unasked`: nobody pressed, so no page opens.
    async (
      teamId: string,
      mount: SetupMount | null,
      { sharedAccountId, only, unasked, orca, press }: SlackSetUpOptions = {}
    ) => {
      if (mount === null || mounted.current !== mount) {
        return
      }
      const adding = (): void => setStep({ kind: 'adding', teamId })
      if (unasked) {
        adding()
      } else {
        setStep(orca ? { ...orca, busy: true } : { kind: 'setting-up' })
      }
      const host = botSlackCalls(bot.hostId)
      const viaOrca = { viaOrca: true, adminRequest: press === 'ask' ? 'send' : 'offer' } as const
      const args = { botId: bot.id, teamId, ...(only ? {} : viaOrca) }
      const known = readBotSlack(bot)
      const before = known.status === 'ready' ? known.slack : null
      const result = await settleSlackSetup(
        teamId,
        () =>
          sharedAccountId
            ? host.setUpAppForAccount({ ...args, expectedAccountId: sharedAccountId })
            : host.setUpApp(args),
        {
          before,
          orca,
          current: () => mounted.current === mount,
          onAdding: adding,
          unasked,
          press
        }
      )
      if (result === null) {
        return
      }
      if ('app' in result) {
        await install(teamId, installLink(result.app), mount)
        return
      }
      if ('step' in result) {
        if (result.step.kind === 'orca') {
          const atOnce = bot.hostId === LOCAL_EXECUTION_HOST_ID && result.step.screen !== 'first'
          const open = !unasked && (orca !== undefined || atOnce)
          await showOrca(result.step, mount, open)
        } else {
          void refreshBotSlack(bot)
          setStep({ ...result.step, ...(sharedAccountId ? { sharedAccountId } : {}) })
        }
        return
      }
      if (sharedAccountId && result.error === CONNECT_ACCOUNT_CHANGED) {
        void refreshBotHostOrcaAccount(bot.hostId, { fresh: true, signal: mount.admission.signal })
        setStep({ kind: 'token', reconnect: false, error: null, only })
        return
      }
      setStep(refusedSlackSetupStep(bot, teamId, sharedAccountId, only, result))
    },
    [bot, install, showOrca]
  )

  const handOff = useCallback(
    // `mount` is the one the action began in.
    async (teamId: string, mount: SetupMount | null) => {
      if (mount === null || mounted.current !== mount) {
        return
      }
      setStep({ kind: 'setting-up', handOff: true })
      const app = await handOffSlackApp(bot, teamId)
      if ('kind' in app) {
        setStep(app)
        return
      }
      await install(teamId, installLink(app), mount)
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
        setStep({
          kind: 'failed',
          code: view.status === 'failed' ? view.error : '',
          ...(view.status === 'failed' && view.detail ? { detail: view.detail } : {})
        })
        return
      }
      const signal = mount.admission.signal
      const next = await initialSlackSetupStep(bot, view.slack, teamId, resume, viaHandOff, signal)
      if (mounted.current === mount) {
        const idle = ['pick', 'prepare', 'orca', 'adding'].includes(next.kind)
        if (returningToTokenForm && idle) {
          setStep({ kind: 'token', reconnect: false, error: null })
        } else if (next.kind === 'adding') {
          void setUp(next.teamId, mount, { unasked: true })
        } else {
          setStep(next)
        }
      }
    },
    [bot, teamId, returningToTokenForm, setUp]
  )

  const submitToken = useCallback(
    async (refreshToken: string) => {
      if (step.kind !== 'token') {
        return
      }
      const { mine, only } = step
      const mount = mounted.current
      setStep({ kind: 'setting-up', handOff: mine })
      // This desktop's own token goes to its own account; otherwise to the bot's host's, as before.
      const grant = await botSlackCalls(mine ? LOCAL_EXECUTION_HOST_ID : bot.hostId).saveGrant({
        refreshToken
      })
      if (!grant.ok) {
        setStep({ ...step, error: botSlackErrorMessage(grant, mine ? null : hostName) })
        return
      }
      await (mine ? handOff(grant.value.teamId, mount) : setUp(grant.value.teamId, mount, { only }))
    },
    [step, bot.hostId, hostName, setUp, handOff]
  )

  const approved = useCallback(
    (destination: ConnectorBrowser) => {
      if ((step.kind === 'ready' || step.kind === 'waiting') && step.link) {
        wait(step.teamId, step.link, false)
        if (destination !== 'regular') {
          onStepAside?.()
        }
      }
    },
    [step, wait, onStepAside]
  )

  const copyLink = useSlackLinkCopy(step, wait)

  const linkStep = step.kind === 'waiting' || step.kind === 'ready' ? step : null
  const expired = useSlackLinkExpired(linkStep?.link?.expiresAt ?? null)
  const { installed, otherUser, uncertain, view } = useSlackApprovalOutcome(
    bot,
    step.kind === 'prepare' || step.kind === 'orca' || step.kind === 'admin'
      ? step.teamId
      : (linkStep?.teamId ?? null),
    (linkStep !== null && !expired) || step.kind === 'orca',
    step.kind === 'waiting' ? step.returnUrl : null,
    step.kind === 'orca' ? step : null
  )
  // Only a wait for Orca's approval reads more of the state than the outcome.
  const slack = step.kind === 'orca' && view.status === 'ready' ? view.slack : null
  // One object per outcome: callers keep the shown step across renders (the outage hook's state).
  const shown = useMemo(
    () => slackSetupShownStep(step, { installed, otherUser, uncertain, expired }, slack),
    [step, installed, otherUser, uncertain, expired, slack]
  )
  const allowedTeam = step.kind === 'orca' && shown.kind === 'adding' ? shown.teamId : null
  useEffect(() => {
    if (allowedTeam) {
      void setUp(allowedTeam, mounted.current, { unasked: true })
    }
  }, [allowedTeam, setUp])
  const continueInSlack = (): void => {
    const mount = mounted.current
    if (step.kind !== 'orca' || !mount) {
      return
    }
    // A link works once and Slack doesn't say how it went, so a second press gets a fresh one.
    void press(() =>
      step.link && step.link.expiresAt > Date.now()
        ? showOrca(step, mount, true)
        : setUp(step.teamId, mount, { orca: step })
    )
  }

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
  const desktopTeamNames = useDesktopSlackTeamNames(
    step.kind === 'pick' && step.sharedAccountId ? step.teamIds : null
  )
  return {
    step: shown,
    desktopTeamNames,
    view,
    retry: start,
    setUp: (setupTeam: string, sharedAccountId?: string, admin?: SlackSetUpOptions['press']) =>
      press(() => setUp(setupTeam, mounted.current, { sharedAccountId, press: admin })),
    connectOnly: (setupTeam: string, sharedAccountId?: string) =>
      press(() => setUp(setupTeam, mounted.current, { sharedAccountId, only: true })),
    continueInSlack,
    handOff: (handOffTeam: string) => handOff(handOffTeam, mounted.current),
    submitToken,
    pasteToken,
    approved,
    copyLink
  }
}
