// An admin has to approve this bot by itself, as the desktop's SlackAdminStep draws it.
import { ActivityIndicator, View } from 'react-native'
import type { SlackAdminStep as AdminStep } from '../../../../src/shared/bots/slack-orca-setup'
import { LIST_ROW_PADDING, ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileBotTextButton } from '../MobileBotTextButton'

export function SlackAdminStep(props: {
  step: AdminStep
  botName: string
  online: boolean
  onAsk: () => void
  onRetry: () => void
  /** Slack's own page: an admin allows the bot there at once. */
  onOwn: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { step } = props
  const disabled = !props.online || step.busy === true
  if (step.approval === 'requested') {
    return (
      <SettingsSection first>
        <ListRow
          title={t('bots.slack.admin.waiting', 'Waiting for your Slack admin…')}
          accessory={<ActivityIndicator size="small" color={colors.textSecondary} />}
        />
      </SettingsSection>
    )
  }
  const denied = step.approval === 'denied'
  return (
    <>
      <SettingsNote>
        {denied
          ? t('bots.slack.admin.denied', 'Your Slack admin said no. Only they can change that.')
          : t('bots.slack.orca.ownApproval', 'Slack wants {{name}} approved separately.', {
              name: props.botName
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
          onPress={denied ? props.onRetry : props.onAsk}
        />
      </SettingsSection>
      {denied ? null : (
        // As "Connect only": the button pads its label by 4 pt, which lines up with the notes.
        <View
          style={{
            alignSelf: 'flex-start',
            marginTop: spacing.md,
            paddingLeft: LIST_ROW_PADDING - spacing.xs
          }}
        >
          <MobileBotTextButton
            label={t('bots.slack.admin.isMe', 'I’m the admin')}
            disabled={disabled}
            onPress={props.onOwn}
          />
        </View>
      )}
    </>
  )
}
