// Connect Slack as a page inside the bot's settings: the desktop's BotSlackSetupDialog and SlackConfigTokenForm,
// for a phone. No hand-off (it needs the desktop's own Orca account) and no clipboard read on return: Paste
// stands in for it.
import { useState, type ReactNode } from 'react'
import { ActivityIndicator } from 'react-native'
import { ArrowUpRight } from 'lucide-react-native'
import {
  SLACK_CONFIG_REFRESH_TOKEN_PREFIX,
  slackAppMessagesUrl,
  slackConfigTokenKind,
  slackTeamState
} from '#shared/connector-bot-slack-contract'
import {
  inAnySlackWorkspace,
  SLACK_APP_LIMIT,
  slackOffersOnly
} from '#shared/bots/slack-orca-setup'
import { TextField } from '../../components/composer-input/TextField'
import { failToast } from '../../components/feedback/fail-toast'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { StepNumber } from '../tools/MobileBotToolSignInPage'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useClipboardReader } from '../../platform/clipboard/clipboard'
import { openExternalLink } from '../../platform/external-links/external-link'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { MobileConnectorLogo } from './MobileConnectorSourceIcon'
import { slackErrorMessage } from './mobile-slack-copy'
import { MobileConnectorTryIt } from './MobileConnectorTryIt'
import {
  SlackAdminStep,
  SlackConnectOnly,
  SlackOrcaStep,
  SlackPickStep,
  SlackProblemStep,
  SlackUncertainStep
} from './MobileSlackSetupSteps'
import type { PhoneSlackView } from './use-phone-bot-slack'
import { usePhoneSlackSetup } from './use-phone-slack-setup'

// Where Slack lists "Your App Configuration Tokens".
const SLACK_APPS_URL = 'https://api.slack.com/apps'
const TOKEN_PLACEHOLDER = `${SLACK_CONFIG_REFRESH_TOKEN_PREFIX}…`

export function MobileBotSlackSetup(props: {
  client: RpcClient | null
  botId: string
  botName: string
  teamId: string | undefined
  inSlack: boolean
  knownTeams: readonly string[]
  /** The host's bots, whose Slack reads name the workspaces to pick from. */
  hostBots: readonly PhoneBot[]
  slack: { view: PhoneSlackView; refresh: () => Promise<PhoneSlackView> }
  hostName: string
  online: boolean
  banner: ReactNode
  showToast: (message: string) => void
  onClose: () => void
  /** Installed, after Try it: the workspace's page takes over. */
  onInstalled: (teamId: string) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const setup = usePhoneSlackSetup({ ...props, t })
  const { step } = setup
  const [token, setToken] = useState('')
  const [accessPasted, setAccessPasted] = useState(false)
  const clipboard = useClipboardReader()
  useBackClaim(() => {
    if (step.kind === 'installed') {
      props.onInstalled(step.teamId)
    } else {
      props.onClose()
    }
    return true
  })

  const send = (value: string) => {
    setToken('')
    setAccessPasted(false)
    setup.submitToken(value)
  }
  // A pasted refresh token goes straight in, as on the desktop; the access token gets a pointer to the other.
  const take = (text: string) => {
    const kind = slackConfigTokenKind(text)
    if (kind === 'refresh' && props.online) {
      send(text.trim())
    } else if (kind === 'access') {
      setToken('')
      setAccessPasted(true)
    } else {
      setAccessPasted(false)
      setToken(text)
    }
  }
  // Empty also covers a refused iOS paste.
  const paste = async () => {
    const text = await clipboard.readText().catch(() => '')
    if (text.trim()) {
      take(text)
    } else {
      failToast(
        props.showToast,
        t('session.useTerminalPaste.clipboardReadFailed', "Couldn't read the clipboard")
      )
    }
  }
  // Only text that lands at once is a paste; typed text waits for Create.
  const change = (text: string) => {
    if (text.length - token.length > 1) {
      take(text)
    } else {
      setAccessPasted(false)
      setToken(text)
    }
  }
  const trimmed = token.trim()
  const tokenStep = step.kind === 'token' ? step : null
  const canCreate = tokenStep !== null && trimmed.length > 0 && props.online

  if (step.kind === 'installed') {
    const team =
      props.slack.view.status === 'ready'
        ? slackTeamState(props.slack.view.slack, step.teamId)
        : null
    const installed = team?.state === 'installed' ? team : null
    return (
      <MobileConnectorTryIt
        connector="slack"
        subtitle={t('bots.slack.setup.isIn', '{{name}} is in Slack', { name: props.botName })}
        heading={t('bots.slack.setup.tryIt', 'Try it in any channel or DM')}
        prompt={{
          text: t('bots.slack.setup.preview.askPlain', '@{{name}} summarize this thread', {
            name: props.botName
          })
        }}
        more={
          installed ? (
            <ListRow
              leading={<ArrowUpRight size={18} color={colors.accentBlue} />}
              accent
              title={t('bots.slack.setup.openInSlack', 'Message it in Slack')}
              accessibilityRole="link"
              onPress={() =>
                openExternalLink(slackAppMessagesUrl(installed.appId, installed.teamId))
              }
            />
          ) : undefined
        }
        banner={props.banner}
        showToast={props.showToast}
        onDone={() => props.onInstalled(step.teamId)}
      />
    )
  }
  const appLimitTeam =
    step.kind === 'failed' && step.detail === SLACK_APP_LIMIT ? step.teamId : undefined
  // Slack has the request or the app, or refused: there is nothing left to cancel.
  const asked = appLimitTeam !== undefined || (step.kind === 'admin' && step.approval !== 'needed')
  const header = (
    <SheetHeader
      title={
        props.teamId === undefined && inAnySlackWorkspace(props.slack.view, props.inSlack)
          ? t('bots.slack.setup.connectAnother', 'Connect another Slack workspace')
          : t('bots.slack.setup.connect', 'Connect Slack')
      }
      subtitle={t('bots.setup.for', 'for {{name}}', { name: props.botName })}
      leading={{
        label: asked ? t('common.close', 'Close') : t('bots.slack.setup.cancel', 'Cancel'),
        symbol: 'close',
        onPress: props.onClose
      }}
      trailing={
        tokenStep
          ? {
              label: tokenStep.unsure
                ? t('bots.slack.reconnect.continue', 'Continue')
                : tokenStep.reconnect
                  ? t('bots.slack.setup.reconnectShort', 'Reconnect')
                  : t('bots.slack.setup.createShort', 'Create'),
              symbol: tokenStep.unsure || tokenStep.reconnect ? undefined : 'check',
              disabled: !canCreate,
              onPress: () => send(trimmed)
            }
          : undefined
      }
    />
  )
  const overLimitTeam =
    step.kind === 'failed' && slackOffersOnly(step.detail) ? step.teamId : undefined
  const mark = <MobileConnectorLogo source="slack" size={28} />
  const body = (() => {
    switch (step.kind) {
      case 'checking':
        return <MobileStateView loading title={t('bots.slack.setup.checking', 'Checking Slack…')} />
      case 'setting-up':
      case 'adding':
        return (
          <MobileStateView
            loading
            onRetry={null}
            title={
              step.kind === 'adding'
                ? t('bots.slack.orca.adding', 'Adding {{name}} to Slack…', { name: props.botName })
                : t('bots.slack.setup.settingUp', 'Setting up your Slack app…')
            }
          />
        )
      case 'orca':
        return (
          <SlackOrcaStep
            step={step}
            botName={props.botName}
            online={props.online}
            onContinue={setup.continueInSlack}
            onOnly={() => setup.connectOnly(step.teamId)}
          />
        )
      case 'admin':
        return <SlackAdminStep {...props} step={step} onSetUp={setup.setUp} />
      case 'prepare':
        return (
          <>
            <SettingsNote>
              {step.ownApproval
                ? `${t('bots.slack.orca.ownApproval', 'Slack wants {{name}} approved separately.', { name: props.botName })} `
                : null}
              {t(
                'bots.slack.setup.prepare',
                'Continue to set up this bot’s Slack app, then approve it in Slack.'
              )}
            </SettingsNote>
            <SettingsSection>
              <ListRow
                title={
                  step.update
                    ? t('bots.slack.connection.update', 'Update in Slack')
                    : t('bots.slack.setup.continue', 'Continue setup')
                }
                accent
                disabled={!props.online}
                onPress={() => setup.setUp(step.teamId)}
              />
            </SettingsSection>
          </>
        )
      case 'token':
        return (
          <>
            <SettingsSection
              first
              separatorInset={LIST_LEADING_INSET}
              footer={
                step.reconnect
                  ? step.unsure
                    ? t(
                        'bots.slack.reconnect.whyNeeded',
                        'Orca has no working Slack token for this workspace.'
                      )
                    : t(
                        'bots.slack.reconnect.stopped',
                        'Slack stopped accepting the token {{host}} uses.',
                        { host: props.hostName }
                      )
                  : t(
                      'bots.slack.token.kept',
                      'Orca Cloud keeps this token encrypted so your next bots in this workspace can reuse it.'
                    )
              }
            >
              <ListRow
                leading={<StepNumber n={1} />}
                title={t('bots.slack.token.open', 'Get config token')}
                subtitle={t(
                  'bots.slack.token.step1',
                  'In Slack app settings, find “Your App Configuration Tokens” and choose Generate Token.'
                )}
                subtitleLines={3}
                accessory={<ArrowUpRight size={17} color={colors.textSecondary} />}
                accessibilityRole="link"
                onPress={() => openExternalLink(SLACK_APPS_URL)}
              />
              <ListRow
                leading={<StepNumber n={2} />}
                title={t('bots.slack.token.step2Title', 'Pick the workspace')}
                subtitle={t('bots.slack.token.step2', 'Select the workspace for your bot.')}
              />
              <ListRow
                leading={<StepNumber n={3} />}
                title={t('bots.slack.token.step3Title', 'Paste the Refresh Token')}
                subtitle={t('bots.slack.token.step3', 'Copy the Refresh Token and paste it below.')}
              />
              <TextField
                style={styles.tokenRow}
                accessibilityLabel={t('bots.slack.token.label', 'Configuration refresh token')}
                value={token}
                onChangeText={change}
                placeholder={TOKEN_PLACEHOLDER}
                secureTextEntry
                monospace
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                trailing={
                  <MobileBotTextButton
                    label={t('bots.slack.token.paste', 'Paste')}
                    disabled={!props.online}
                    onPress={() => void paste()}
                  />
                }
              />
            </SettingsSection>
            {accessPasted || step.error ? (
              <SettingsNote error>
                {accessPasted
                  ? t(
                      'bots.slack.token.accessPasted',
                      'That is the Access Token. Copy the Refresh Token, the one next to it.'
                    )
                  : step.error}
              </SettingsNote>
            ) : null}
          </>
        )
      case 'ready':
        return (
          <SettingsSection
            first
            title={t('bots.slack.setup.readyTitle', 'Your Slack app is ready')}
            footer={t(
              'bots.slack.setup.readyDetail',
              'Approve it in Slack to finish. Slack may ask an admin to approve {{name}} first. Once they do, come back here and approve it again.',
              { name: props.botName }
            )}
          >
            <ListRow
              leading={<ArrowUpRight size={18} color={colors.accentBlue} />}
              accent
              title={t('bots.slack.setup.approve', 'Approve in Slack')}
              subtitle={
                step.opened ? t('bots.slack.setup.waiting', 'Waiting for Slack…') : undefined
              }
              accessory={
                step.opened ? (
                  <ActivityIndicator size="small" color={colors.textSecondary} />
                ) : undefined
              }
              accessibilityRole="link"
              disabled={!props.online}
              onPress={setup.approve}
            />
          </SettingsSection>
        )
      case 'pick':
        return (
          <SlackPickStep
            {...props}
            teamIds={step.teamIds}
            slack={props.slack.view}
            onPick={setup.setUp}
            onAnother={setup.pasteToken}
          />
        )
      case 'expired':
      case 'other-user':
        return (
          <SlackProblemStep
            {...props}
            kind={step.kind}
            teamId={step.teamId}
            onNewLink={() => setup.setUp(step.teamId)}
          />
        )
      case 'uncertain':
        return (
          <SlackUncertainStep
            botName={props.botName}
            online={props.online}
            onAgain={() => setup.setUp(step.teamId)}
          />
        )
      case 'failed':
        return (
          <MobileStateView
            iconElement={mark}
            title={slackErrorMessage(step, props.hostName, t)}
            action={
              props.online
                ? {
                    label: t('bots.slack.setup.retry', 'Try again'),
                    // The app is made by now, so starting over would lose the workspace.
                    onPress: appLimitTeam ? () => setup.setUp(appLimitTeam) : setup.retry
                  }
                : null
            }
          />
        )
    }
  })()
  return (
    <>
      {header}
      {props.banner}
      {body}
      {overLimitTeam ? (
        <SlackConnectOnly
          botName={props.botName}
          disabled={!props.online}
          onPress={() => setup.connectOnly(overLimitTeam)}
        />
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // The token is the steps' last row: no box of its own, its text under the steps' titles.
  tokenRow: {
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: 'transparent',
    outlineWidth: 0,
    minHeight: 48,
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING
  }
}))
