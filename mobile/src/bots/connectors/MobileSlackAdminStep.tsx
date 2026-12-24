// An admin has to approve this bot by itself, as the desktop's SlackAdminStep draws it.
import { ActivityIndicator } from 'react-native'
import type { SlackAdminStep as AdminStep } from '../../../../src/shared/bots/slack-orca-setup'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { SlackConnectOnly } from './MobileSlackSetupSteps'
import type { usePhoneSlackSetup } from './use-phone-slack-setup'

export function SlackAdminStep({
  step: { teamId, approval, busy },
  botName,
  online,
  setup
}: {
  step: AdminStep
  botName: string
  online: boolean
  setup: Pick<ReturnType<typeof usePhoneSlackSetup>, 'askAdmin' | 'connectOnly' | 'setUp'>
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
      <SettingsNote>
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
          onPress={() => (denied ? setup.setUp(teamId) : setup.askAdmin(teamId))}
        />
      </SettingsSection>
      {denied ? null : (
        // Slack's own page: an admin allows the bot there at once.
        <SlackConnectOnly
          botName={botName}
          label={t('bots.slack.admin.isMe', 'I’m the admin')}
          disabled={disabled}
          onPress={() => setup.connectOnly(teamId)}
        />
      )}
    </>
  )
}
