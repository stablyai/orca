// Connect Slack's pick and problem steps on the phone, as the desktop's BotSlackSetupDialog draws its
// ConnectorWorkspacePicker and SlackSetupProblemStep.
import { useEffect, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { ArrowUpRight } from 'lucide-react-native'
import { botSlackApps } from '../../../../src/shared/bot-types'
import { slackSetupProblemCode } from '../../../../src/shared/bots/slack-setup-problem-details'
import { slackTeamState } from '../../../../src/shared/connector-bot-slack-contract'
import { LIST_ROW_PADDING, ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../host-bots-operations'
import { MobileConnectorLogo } from '../MobileConnectorSourceIcon'
import { MobileBotTextButton } from '../MobileBotTextButton'
import { spacing } from '../../theme/mobile-theme'
import { readSlack, type PhoneSlackView } from './use-phone-bot-slack'
import {
  slackOrcaWorkspace,
  type SlackAdminStep as AdminStep,
  type SlackOrcaStep as OrcaStep
} from '../../../../src/shared/bots/slack-orca-setup'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Each workspace's name as one of the host's bots there reads it (one read per bot, again once the
 *  phone is back online); its id until known. */
function useSlackTeamNames(
  client: RpcClient | null,
  hostBots: readonly PhoneBot[],
  teamIds: readonly string[],
  online: boolean
): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())
  // The first bot in each workspace, one line of `botId teamId…` each, so the effect reruns only when it changes.
  const readers = new Map<string, string[]>()
  for (const teamId of teamIds) {
    const botId = hostBots.find((bot) => botSlackApps(bot).some((app) => app.teamId === teamId))?.id
    if (botId) {
      readers.set(botId, [...(readers.get(botId) ?? []), teamId])
    }
  }
  const key = [...readers].map(([botId, teams]) => [botId, ...teams].join(' ')).join('\n')
  useEffect(() => {
    if (!client || !online) {
      return
    }
    let current = true
    for (const [botId, ...teams] of key ? key.split('\n').map((line) => line.split(' ')) : []) {
      void readSlack(client, botId).then((read) => {
        if (!current || read?.status !== 'ready') {
          return
        }
        const found = teams.flatMap((teamId) => {
          const team = slackTeamState(read.slack, teamId)
          return team.state === 'installed' && team.teamName
            ? [[teamId, team.teamName] as const]
            : []
        })
        setNames((shown) => new Map([...shown, ...found]))
      })
    }
    return () => {
      current = false
    }
  }, [client, online, key])
  return names
}

export function SlackPickStep(props: {
  client: RpcClient | null
  hostBots: readonly PhoneBot[]
  teamIds: readonly string[]
  /** The bot's own read, which names workspaces none of the host's bots is in. */
  slack: PhoneSlackView
  online: boolean
  onPick: (teamId: string) => void
  onAnother: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const names = useSlackTeamNames(props.client, props.hostBots, props.teamIds, props.online)
  const orcaName = (teamId: string) =>
    props.slack.status === 'ready' && slackOrcaWorkspace(props.slack.slack, teamId)?.teamName
  return (
    <SettingsSection first title={t('bots.slack.setup.pick', 'Choose a Slack workspace.')}>
      {props.teamIds.map((teamId) => (
        <ListRow
          key={teamId}
          leading={<MobileConnectorLogo source="slack" size={20} />}
          title={names.get(teamId) || orcaName(teamId) || teamId}
          navigates
          disabled={!props.online}
          onPress={() => props.onPick(teamId)}
        />
      ))}
      <ListRow
        leading={<ArrowUpRight size={18} color={colors.accentBlue} />}
        accent
        title={t('bots.slack.setup.another', 'Connect another workspace')}
        disabled={!props.online}
        onPress={props.onAnother}
      />
    </SettingsSection>
  )
}

/** Before Slack's page of the bot's own app. */
export function SlackPrepareStep(props: {
  /** The bot Slack wants approved by itself, though Orca is allowed. */
  ownApproval?: string
  update: boolean
  online: boolean
  onContinue: () => void
}) {
  const t = useMobileTranslation()
  return (
    <>
      <SettingsNote>
        {props.ownApproval
          ? `${t('bots.slack.orca.ownApproval', 'Slack wants {{name}} approved separately.', { name: props.ownApproval })} `
          : null}
        {t(
          'bots.slack.setup.prepare',
          'Continue to set up this bot’s Slack app, then approve it in Slack.'
        )}
      </SettingsNote>
      <SettingsSection>
        <ListRow
          title={
            props.update
              ? t('bots.slack.connection.update', 'Update in Slack')
              : t('bots.slack.setup.continue', 'Continue setup')
          }
          accent
          disabled={!props.online}
          onPress={props.onContinue}
        />
      </SettingsSection>
    </>
  )
}

/** Today's way for this bot alone. */
export function SlackConnectOnly(props: {
  botName: string
  disabled: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  return (
    // The button pads its label by 4 pt; the label lines up with the notes.
    <View
      style={{
        alignSelf: 'flex-start',
        marginTop: spacing.md,
        paddingLeft: LIST_ROW_PADDING - spacing.xs
      }}
    >
      <MobileBotTextButton
        label={t('bots.slack.orca.only', 'Connect only {{name}}', { name: props.botName })}
        disabled={props.disabled}
        onPress={props.onPress}
      />
    </View>
  )
}

/** Slack asks about Orca once for the whole workspace; Orca then adds this bot and later ones. */
export function SlackOrcaStep(props: {
  step: OrcaStep
  botName: string
  online: boolean
  onContinue: () => void
  onOnly: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { step, botName: name } = props
  const disabled = !props.online || step.busy === true
  const opened = !step.already && step.link === null
  return (
    <>
      <SettingsSection
        first
        footer={
          step.already
            ? t(
                'bots.slack.orca.already',
                '{{workspace}} already has Orca in Slack. Press Allow there to add {{name}}.',
                { workspace: step.teamName ?? step.teamId, name }
              )
            : t(
                'bots.slack.orca.waitingDetail',
                'Finish in Slack. If an admin has to approve Orca, come back here once they do.'
              )
        }
      >
        <ListRow
          leading={<ArrowUpRight size={18} color={colors.accentBlue} />}
          accent
          title={t('bots.slack.orca.continue', 'Continue in Slack')}
          subtitle={opened ? t('bots.slack.setup.waiting', 'Waiting for Slack…') : undefined}
          accessory={
            opened ? <ActivityIndicator size="small" color={colors.textSecondary} /> : undefined
          }
          accessibilityRole="link"
          disabled={disabled}
          onPress={props.onContinue}
        />
      </SettingsSection>
      {step.already && step.teamName ? null : (
        <SlackConnectOnly botName={name} disabled={disabled} onPress={props.onOnly} />
      )}
    </>
  )
}

/** An admin has to approve this bot by itself, as the desktop's SlackAdminStep draws it. */
export function SlackAdminStep({
  step: { approval, busy },
  botName,
  online,
  onAsk
}: {
  step: AdminStep
  botName: string
  online: boolean
  onAsk: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const disabled = !online || busy === true
  if (approval === 'requested') {
    return (
      <SettingsSection first>
        <ListRow
          title={t('bots.slack.admin.waiting', 'Waiting for your Slack admin…')}
          accessory={<ActivityIndicator size="small" color={colors.textSecondary} />}
        />
      </SettingsSection>
    )
  }
  const denied = approval === 'denied'
  return (
    <>
      <SettingsNote alert={denied}>
        {denied
          ? t(
              'bots.slack.admin.denied',
              'Slack didn’t allow this. Only your Slack admin can change that.'
            )
          : t('bots.slack.orca.ownApproval', 'Slack wants {{name}} approved separately.', {
              name: botName
            })}
      </SettingsNote>
      <SettingsSection>
        <ListRow
          title={
            denied
              ? t('bots.slack.setup.retry', 'Try again')
              : t('bots.slack.admin.ask', 'Ask your admin')
          }
          accent
          disabled={disabled}
          onPress={onAsk}
        />
      </SettingsSection>
    </>
  )
}

/** Slack may hold an app Orca has no secrets for: the person looks before another one is made. */
export function SlackUncertainStep(props: {
  botName: string
  online: boolean
  onAgain: () => void
}) {
  const t = useMobileTranslation()
  const [checked, setChecked] = useState(false)
  return (
    <>
      <SettingsNote>
        {t(
          'bots.slack.setup.uncertain',
          'Slack may have created an app named {{name}} that Orca cannot use. Delete it in Slack app settings if it is there, then set up again.',
          { name: props.botName }
        )}
      </SettingsNote>
      <SettingsSection>
        <ListRow
          title={t(
            'bots.slack.setup.uncertainChecked',
            'I checked Slack: there is no such app, or I deleted it'
          )}
          wrapTitle
          selected={checked}
          accessibilityRole="checkbox"
          onPress={() => setChecked((value) => !value)}
        />
        <ListRow
          title={t('bots.slack.setup.again', 'Set up again')}
          accent
          disabled={!checked || !props.online}
          onPress={props.onAgain}
        />
      </SettingsSection>
    </>
  )
}

/** What happened, one way forward, and under Details the codes for whoever reads them to support. */
export function SlackProblemStep(props: {
  kind: 'expired' | 'other-user'
  teamId: string
  client: RpcClient | null
  hostBots: readonly PhoneBot[]
  botName: string
  hostName: string
  online: boolean
  onNewLink: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const names = useSlackTeamNames(props.client, props.hostBots, [props.teamId], props.online)
  const other = props.kind === 'other-user'
  return (
    <>
      <SettingsSection first>
        <ListRow
          leading={<MobileConnectorLogo source="slack" size={20} />}
          title={
            other
              ? t(
                  'bots.slack.problem.otherUser',
                  'A different Slack account approved the connection.'
                )
              : t('bots.slack.problem.expired', 'Slack sign-in didn’t finish.')
          }
          wrapTitle
          subtitle={
            other
              ? t(
                  'bots.slack.problem.otherUserNext',
                  'Someone signed in to another Slack account approved the Slack link, so {{bot}} can’t act as you. Get a new link and approve it while signed in to your own Slack account.',
                  { bot: props.botName }
                )
              : t(
                  'bots.slack.problem.expiredNext',
                  'The Slack link expired before anyone approved the connection.'
                )
          }
          subtitleLines={5}
        />
        <ListRow
          leading={<ArrowUpRight size={18} color={colors.accentBlue} />}
          accent
          title={t('bots.slack.setup.newLink', 'Get a new link')}
          accessibilityRole="link"
          disabled={!props.online}
          onPress={props.onNewLink}
        />
      </SettingsSection>
      <SettingsSection title={t('common.details', 'Details')}>
        <ListRow
          title={t('bots.slack.problem.code', 'Code')}
          value={slackSetupProblemCode({ kind: props.kind, teamId: props.teamId })}
        />
        <ListRow title={t('bots.slack.problem.computer', 'Computer')} value={props.hostName} />
        <ListRow
          title={t('bots.slack.problem.workspace', 'Workspace')}
          value={names.get(props.teamId) ?? props.teamId}
        />
      </SettingsSection>
    </>
  )
}
