// One run of Connect Slack on the phone, the desktop's use-bot-slack-setup for a paired computer's bot: its
// steps from the cloud's state, the token form, and Slack's install page in the phone's browser. Slack returns
// to Orca Cloud, not the computer, so the phone finishes it and watches the bot's state for the install.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  onePressAtATime,
  settleSlackSetup,
  slackOrcaOpened,
  slackOrcaShown,
  slackOrcaStart,
  slackOrcaWorkspace,
  slackSetupTeamIds,
  type SlackAdminPress,
  type SlackOrcaStep
} from '../../../../src/shared/bots/slack-orca-setup'
import type { Translate } from '../../i18n/mobile-i18n'
import { openExternalLink } from '../../platform/external-links/external-link'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { slackCall, slackSaveGrant, slackSetUpApp } from './bot-slack-operations'
import { slackErrorMessage } from './mobile-slack-copy'
import {
  slackTeamState,
  type ConnectorBotSlackState,
  type ConnectorBotSlackStateResponse
} from '../../../../src/shared/connector-bot-slack-contract'
import {
  followInstall,
  installLink,
  useLinkExpired,
  type PhoneSlackSetupStep
} from './phone-slack-install-wait'
import type { PhoneSlackView } from './use-phone-bot-slack'

/** Not while it is behind on permissions: the approval a setup waits for isn't in then. */
const inSlackNow = (team: ConnectorBotSlackState | null): boolean =>
  team?.state === 'installed' && !team.updateNeeded && !team.updateAvailable

type SetUpOptions = {
  only?: true
  unasked?: true
  /** The waiting step whose Continue was pressed: its fresh link opens at once. */
  orca?: SlackOrcaStep
  press?: SlackAdminPress
  /** The bot's Slack as just read, where that is newer than what shows. */
  read?: ConnectorBotSlackStateResponse
}

export function usePhoneSlackSetup(props: {
  client: RpcClient | null
  botId: string
  /** The workspace to finish or update; none: the bot's first, or another one. */
  teamId: string | undefined
  /** The bot is already in a Slack workspace, so none means another. */
  inSlack: boolean
  /** Workspaces other bots on this host are in (most recent first), whose tokens Orca Cloud keeps. */
  knownTeams: readonly string[]
  slack: { view: PhoneSlackView; refresh: () => Promise<PhoneSlackView> }
  hostName: string
  t: Translate
}): {
  step: PhoneSlackSetupStep
  retry: () => void
  setUp: (teamId: string, press?: SlackAdminPress) => void
  /** Today's way for this bot alone. */
  connectOnly: (teamId: string) => void
  /** Opens Slack's page of Orca, with a fresh link after the first. */
  continueInSlack: () => void
  /** A workspace none of the host's bots is in: its token first. */
  pasteToken: () => void
  submitToken: (token: string) => void
  approve: () => void
} {
  const { client, botId, slack, hostName, t } = props
  const [step, setStep] = useState<PhoneSlackSetupStep>({ kind: 'checking' })
  const [press] = useState(onePressAtATime)
  // A page left behind never goes on when a slow answer lands.
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const show = (next: PhoneSlackSetupStep) => {
    if (alive.current) {
      setStep(next)
    }
  }

  // A link that did not open stays, to press again.
  const showOpened = async (orca: SlackOrcaStep) => {
    if (alive.current && orca.link) {
      setStep({ ...orca, busy: true })
      const opened = await openExternalLink(orca.link.authorizeUrl)
      show(slackOrcaOpened(orca, opened))
    }
  }

  const setUp = useCallback(
    // `unasked`: Orca goes on by itself, so no page is asked for.
    async (teamId: string, { only, unasked, orca, press, read }: SetUpOptions = {}) => {
      // A cancelled setup sends nothing more.
      if (!client || !alive.current) {
        return
      }
      const adding = () => show({ kind: 'adding', teamId })
      if (unasked) {
        adding()
      } else {
        show(orca ? { ...orca, busy: true } : { kind: 'setting-up' })
      }
      const viaOrca = { viaOrca: true, adminRequest: press === 'ask' ? 'send' : 'offer' } as const
      const params = { botId, teamId, ...(only ? {} : viaOrca) }
      const before = read ?? (slack.view.status === 'ready' ? slack.view.slack : null)
      const result = await settleSlackSetup(
        teamId,
        () =>
          slackCall(
            () => slackSetUpApp.request(client, params, { failWhenDisconnected: true }),
            slackSetUpApp.interpret
          ),
        {
          before,
          orca,
          current: () => alive.current,
          onAdding: adding,
          unasked,
          press
        }
      )
      if (result === null) {
        return
      }
      if ('error' in result) {
        const view = await slack.refresh()
        const team = view.status === 'ready' ? slackTeamState(view.slack, teamId) : null
        // Finished on another device meanwhile.
        if (inSlackNow(team)) {
          show({ kind: 'installed', teamId })
          return
        }
        if (result.error !== 'grant_expired') {
          show({ kind: 'failed', code: result.error, detail: result.detail, teamId })
          return
        }
        // A token lapsed only where this bot's app was made with one, as its latest read says.
        const made = team !== null && team.state !== 'not_created'
        show({
          kind: 'token',
          reconnect: true,
          error: null,
          teamId,
          ...(made ? {} : { unsure: true }),
          ...(only ? { only } : {})
        })
        return
      }
      // The wait reads this attempt's state, never the last one's refusal.
      await slack.refresh()
      if ('app' in result) {
        show({ kind: 'ready', teamId, link: installLink(result.app), opened: false })
      } else if (orca && result.step.kind === 'orca') {
        await showOpened(result.step)
      } else {
        show(result.step)
      }
    },
    // `show` only sets state.
    [client, botId, slack]
  )

  const start = useCallback(async () => {
    show({ kind: 'checking' })
    const view = await slack.refresh()
    if (view.status !== 'ready') {
      show({
        kind: 'failed',
        code: view.status === 'failed' ? view.error : '',
        ...(view.status === 'failed' && view.detail ? { detail: view.detail } : {})
      })
      return
    }
    // Opened from Add a connector on a bot already in Slack: another workspace.
    if (props.teamId === undefined && props.inSlack) {
      const others = slackSetupTeamIds(view.slack, props.knownTeams)
      show(
        others.length > 0
          ? { kind: 'pick', teamIds: others }
          : { kind: 'token', reconnect: false, error: null }
      )
      return
    }
    const orca = props.teamId ? slackOrcaStart(view.slack, props.teamId) : null
    if (orca?.kind === 'adding') {
      return void setUp(orca.teamId, { unasked: true, read: view.slack })
    }
    if (orca) {
      return show(orca)
    }
    const state = slackTeamState(view.slack, props.teamId)
    // Opened without a workspace, a setup left waiting in one is a choice, so another can start.
    const choose = props.teamId === undefined && slackOrcaWorkspace(view.slack) !== null
    const chooseWorkspace = () => {
      // These are guesses, even one alone: this bot may be meant for another workspace.
      const teamIds = slackSetupTeamIds(view.slack, props.knownTeams)
      return show(
        teamIds.length > 0
          ? { kind: 'pick', teamIds }
          : { kind: 'token', reconnect: false, error: null }
      )
    }
    if (choose) {
      return chooseWorkspace()
    }
    switch (state.state) {
      case 'installed':
        return state.updateNeeded || state.updateAvailable
          ? show({ kind: 'prepare', teamId: state.teamId, update: true })
          : show({ kind: 'installed', teamId: state.teamId })
      case 'created':
        return props.teamId !== undefined
          ? show({ kind: 'prepare', teamId: state.teamId, update: false })
          : chooseWorkspace()
      case 'uncertain':
        return show({ kind: 'uncertain', teamId: state.teamId })
      case 'grant_expired':
        return show({ kind: 'token', reconnect: true, error: null, teamId: state.teamId })
      case 'not_created':
        return props.teamId
          ? show({ kind: 'prepare', teamId: props.teamId, update: false })
          : chooseWorkspace()
    }
  }, [slack, props.teamId, props.inSlack, props.knownTeams, setUp])

  // Once per open: a re-read must not reset a step the owner has reached.
  const started = useRef(false)
  useEffect(() => {
    if (!started.current) {
      started.current = true
      void start()
    }
  }, [start])

  const submitToken = useCallback(
    async (refreshToken: string) => {
      if (step.kind !== 'token' || !client) {
        return
      }
      const { only } = step
      show({ kind: 'setting-up' })
      const grant = await slackCall(
        () => slackSaveGrant.request(client, { refreshToken }, { failWhenDisconnected: true }),
        slackSaveGrant.interpret
      )
      if (!grant.ok) {
        show({ ...step, error: slackErrorMessage(grant, hostName, t) })
        return
      }
      await setUp(grant.value.teamId, { only })
    },
    [step, client, hostName, t, setUp]
  )

  const approve = useCallback(() => {
    if (step.kind !== 'ready') {
      return
    }
    openExternalLink(step.link.authorizeUrl)
    setStep({ ...step, opened: true })
  }, [step])

  const continueInSlack = () => {
    if (step.kind !== 'orca') {
      return
    }
    // A link works once and Slack doesn't say how it went, so a second press gets a fresh one.
    void press(() =>
      step.link && step.link.expiresAt > Date.now()
        ? showOpened(step)
        : setUp(step.teamId, { orca: step })
    )
  }

  // Watches for the install while Slack's page is open: every 3 s for 10 minutes, and on return to the app.
  const expired = useLinkExpired(step.kind === 'ready' ? step.link.expiresAt : null)
  const watching = step.kind === 'orca' || (step.kind === 'ready' && step.opened && !expired)
  const { refresh } = slack
  // `step`: each press makes a new one, which starts the wait's time anew, as on the desktop.
  useEffect(() => (watching ? followInstall(refresh) : undefined), [watching, step, refresh])

  const waited =
    (step.kind === 'prepare' ||
      step.kind === 'admin' ||
      step.kind === 'orca' ||
      (step.kind === 'ready' && step.opened)) &&
    slack.view.status === 'ready'
      ? slackTeamState(slack.view.slack, step.teamId)
      : null
  const shown: PhoneSlackSetupStep = (() => {
    if (
      step.kind !== 'ready' &&
      step.kind !== 'prepare' &&
      step.kind !== 'admin' &&
      step.kind !== 'orca'
    ) {
      return step
    }
    if (inSlackNow(waited)) {
      return { kind: 'installed', teamId: step.teamId }
    }
    if (step.kind === 'orca') {
      return slackOrcaShown(step, slack.view.status === 'ready' ? slack.view.slack : null)
    }
    if (step.kind === 'prepare' || step.kind === 'admin') {
      return waited?.state === 'uncertain' ? { kind: 'uncertain', teamId: step.teamId } : step
    }
    if (waited?.state === 'created' && waited.oauthFailure === 'other_user') {
      return { kind: 'other-user', teamId: step.teamId }
    }
    return expired ? { kind: 'expired', teamId: step.teamId } : step
  })()
  const allowedTeam = step.kind === 'orca' && shown.kind === 'adding' ? shown.teamId : null
  useEffect(() => {
    if (allowedTeam) {
      void setUp(allowedTeam, { unasked: true })
    }
  }, [allowedTeam, setUp])
  // Installed is final: the watch stops, and a later read can't take Try it away.
  const installedTeam =
    shown.kind === 'installed' && step.kind !== 'installed' ? shown.teamId : null
  useEffect(() => {
    if (installedTeam) {
      setStep({ kind: 'installed', teamId: installedTeam })
    }
  }, [installedTeam])

  return {
    step: shown,
    retry: () => void start(),
    setUp: (teamId, admin) => void press(() => setUp(teamId, { press: admin })),
    connectOnly: (teamId) => void press(() => setUp(teamId, { only: true })),
    continueInSlack,
    pasteToken: () => show({ kind: 'token', reconnect: false, error: null }),
    submitToken: (token) => void submitToken(token),
    approve
  }
}
