// One run of Connect Slack on the phone, the desktop's use-bot-slack-setup for a paired computer's bot: its
// steps from the cloud's state, the token form, and Slack's install page in the phone's browser. Slack returns
// to Orca Cloud, not the computer, so the phone finishes it and watches the bot's state for the install.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  settleSlackSetup,
  slackOrcaShown,
  slackOrcaStart,
  slackOrcaWorkspace,
  slackSetupTeamIds,
  type SlackAddingStep,
  type SlackOrcaStep
} from '../../../../src/shared/bots/slack-orca-setup'
import type { Translate } from '../../i18n/mobile-i18n'
import { openExternalLink } from '../../platform/external-links/external-link'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { slackCall, slackSaveGrant, slackSetUpApp } from './bot-slack-operations'
import { slackErrorMessage } from './mobile-slack-copy'
import { slackTeamState } from '../../../../src/shared/connector-bot-slack-contract'
import {
  followInstall,
  installLink,
  useLinkExpired,
  type InstallLink
} from './phone-slack-install-wait'
import type { PhoneSlackView } from './use-phone-bot-slack'

export type PhoneSlackSetupStep =
  | { kind: 'checking' }
  /** Workspaces the host's other bots are in, as the desktop asks when there is more than one. */
  | { kind: 'pick'; teamIds: readonly string[] }
  /** `ownApproval`: Orca is allowed there, yet Slack wants this bot approved by itself. */
  | { kind: 'prepare'; teamId: string; update: boolean; ownApproval?: true }
  /** `teamId`: the workspace whose token lapsed. `unsure`: Slack refused, yet this bot's app was never
   *  made there, so no token may ever have been saved. */
  | {
      kind: 'token'
      reconnect: boolean
      error: string | null
      teamId?: string
      unsure?: true
      only?: true
    }
  | { kind: 'setting-up' }
  | SlackAddingStep
  | SlackOrcaStep
  /** The app is made; `opened` once Slack's page was opened, so the install is watched for. */
  | { kind: 'ready'; teamId: string; link: InstallLink; opened: boolean }
  | { kind: 'expired'; teamId: string }
  /** Slack says a Slack user other than the token's approved the link. */
  | { kind: 'other-user'; teamId: string }
  | { kind: 'uncertain'; teamId: string }
  | { kind: 'installed'; teamId: string }
  /** `detail`: Slack's own reason for a refusal. */
  | { kind: 'failed'; code: string; detail?: string; teamId?: string }

type SetUpOptions = {
  only?: true
  unasked?: true
  /** The waiting step whose Continue was pressed: its fresh link opens at once. */
  orca?: SlackOrcaStep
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
  setUp: (teamId: string) => void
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
      show(opened ? { ...orca, link: null } : orca)
    }
  }

  const setUp = useCallback(
    // `unasked`: Orca goes on by itself, so no page is asked for.
    async (teamId: string, { only, unasked, orca }: SetUpOptions = {}) => {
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
      const params = { botId, teamId, ...(only ? {} : { viaOrca: true as const }) }
      const result = await settleSlackSetup(
        teamId,
        () =>
          slackCall(
            () => slackSetUpApp.request(client, params, { failWhenDisconnected: true }),
            slackSetUpApp.interpret
          ),
        { current: () => alive.current, onAdding: adding, unasked }
      )
      if (result === null) {
        return
      }
      if ('error' in result) {
        if (result.error !== 'grant_expired') {
          show({ kind: 'failed', code: result.error, detail: result.detail, teamId })
          return
        }
        // A token lapsed only where this bot's app was made with one, as its latest read says.
        const view = await slack.refresh()
        const made =
          view.status === 'ready' && slackTeamState(view.slack, teamId).state !== 'not_created'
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
    const goOn = (teamId: string): boolean => {
      const orca = slackOrcaStart(view.slack, teamId)
      if (orca?.kind === 'adding') {
        void setUp(orca.teamId, { unasked: true })
      } else if (orca) {
        show(orca)
      }
      return orca !== null
    }
    if (props.teamId && goOn(props.teamId)) {
      return
    }
    const state = slackTeamState(view.slack, props.teamId)
    // Opened without a workspace, a setup left waiting in one is a choice, so another can start.
    const choose = props.teamId === undefined && slackOrcaWorkspace(view.slack) !== null
    const chooseWorkspace = () => {
      const known = slackSetupTeamIds(view.slack, props.teamId ? [props.teamId] : props.knownTeams)
      // More than one workspace on this host: the owner picks, never the latest by default.
      if (choose || known.length > 1) {
        return show({ kind: 'pick', teamIds: known })
      }
      if (!known[0]) {
        return show({ kind: 'token', reconnect: false, error: null })
      }
      return goOn(known[0]) || show({ kind: 'prepare', teamId: known[0], update: false })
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
        return chooseWorkspace()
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
    if (step.link && step.link.expiresAt > Date.now()) {
      void showOpened(step)
    } else {
      void setUp(step.teamId, { orca: step })
    }
  }

  // Watches for the install while Slack's page is open: every 3 s for 10 minutes, and on return to the app.
  const expired = useLinkExpired(step.kind === 'ready' ? step.link.expiresAt : null)
  const watching = step.kind === 'orca' || (step.kind === 'ready' && step.opened && !expired)
  const { refresh } = slack
  // `step`: each press makes a new one, which starts the wait's time anew, as on the desktop.
  useEffect(() => (watching ? followInstall(refresh) : undefined), [watching, step, refresh])

  const waited =
    (step.kind === 'prepare' || step.kind === 'orca' || (step.kind === 'ready' && step.opened)) &&
    slack.view.status === 'ready'
      ? slackTeamState(slack.view.slack, step.teamId)
      : null
  const shown: PhoneSlackSetupStep = (() => {
    if (step.kind !== 'ready' && step.kind !== 'prepare' && step.kind !== 'orca') {
      return step
    }
    // Still behind on permissions: the approval this flow waits for isn't in.
    if (waited?.state === 'installed' && !waited.updateNeeded && !waited.updateAvailable) {
      return { kind: 'installed', teamId: step.teamId }
    }
    if (step.kind === 'orca') {
      return slackOrcaShown(step, slack.view.status === 'ready' ? slack.view.slack : null)
    }
    if (step.kind === 'prepare') {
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
    setUp: (teamId) => void setUp(teamId),
    connectOnly: (teamId) => void setUp(teamId, { only: true }),
    continueInSlack,
    pasteToken: () => show({ kind: 'token', reconnect: false, error: null }),
    submitToken: (token) => void submitToken(token),
    approve
  }
}
