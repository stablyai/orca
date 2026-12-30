import { View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import type { DataAccountRefusal } from '../../../src/shared/agent-launch/environment/managed-data-account-resume'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { OpenCodeIcon } from '../components/icons/AgentIcons'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** A terminal whose saved account is gone or can't be read. */
export function MobileTerminalAccountRefusal({
  refusal,
  onRetry
}: {
  refusal: DataAccountRefusal
  onRetry: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const agent = TUI_AGENT_DISPLAY_NAMES[refusal.provider]
  return (
    <View style={{ flex: 1, backgroundColor: colors.chatCanvas }}>
      {refusal.reason === 'removed' ? (
        <MobileStateView
          iconElement={
            refusal.provider === 'opencode' ? (
              <OpenCodeIcon size={28} />
            ) : (
              <MobileAgentIcon agentId={refusal.provider} size={28} />
            )
          }
          title={t('session.accountRefusal.removed', '{{agent}} account removed', { agent })}
          message={t(
            'session.accountRefusal.removedDetail',
            'This terminal’s conversation was deleted with it.'
          )}
        />
      ) : (
        <MobileStateView
          icon={CircleAlert}
          title={t('session.accountRefusal.unreadable', 'Couldn’t read the {{agent}} account', {
            agent
          })}
          action={
            refusal.final
              ? undefined
              : { label: t('session.accountRefusal.tryAgain', 'Try again'), onPress: onRetry }
          }
        />
      )}
    </View>
  )
}
