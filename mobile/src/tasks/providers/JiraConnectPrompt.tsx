import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { View } from '../../ui/primitives'
import { EmptyState } from '../../ui/components/EmptyState'

function JiraLogo({ size, color }: { size?: number; color?: string }) {
  return <TaskProviderLogo provider="jira" size={size} color={color ?? ''} />
}

type Props = {
  credentialError: string | null
  unavailableReason: string | null
  disabled: boolean
  onCheckAgain: () => void
  /** Null when the host cannot take Jira credentials from a phone; setup then stays on desktop. */
  onConnect: (() => void) | null
  bottomInset?: number
}

export function JiraConnectPrompt({
  credentialError,
  unavailableReason,
  disabled,
  onCheckAgain,
  onConnect,
  bottomInset
}: Props) {
  const t = useMobileTranslation()
  if (unavailableReason) {
    return (
      <HostUpdateNotice
        variant="screen"
        feature={t('components.jiraConnectPrompt.needsNewerOrca', 'Jira needs a newer version.')}
        recheck={
          disabled
            ? null
            : {
                label: t('components.jiraConnectPrompt.checkAgain', 'Check again'),
                onPress: onCheckAgain
              }
        }
        {...(bottomInset !== undefined ? { bottomInset } : {})}
      />
    )
  }
  const canConnect = onConnect !== null
  const unreadable = credentialError
    ? t(
        'components.jiraConnectPrompt.credentialUnreadable',
        'Jira is saved but unreadable: {{credentialError}}',
        { credentialError }
      )
    : null
  const action = disabled
    ? undefined
    : canConnect
      ? { label: t('components.jiraConnectPrompt.connect', 'Connect Jira'), onPress: onConnect }
      : {
          label: t('components.jiraConnectPrompt.checkAgain', 'Check again'),
          onPress: onCheckAgain
        }
  return (
    <View className="flex-1" style={{ paddingBottom: bottomInset ?? 0 }}>
      <EmptyState
        icon={JiraLogo}
        title={
          canConnect
            ? t('components.jiraConnectPrompt.connectTitle', 'Connect your Jira account')
            : t('components.jiraConnectPrompt.connectOnDesktop', 'Connect Jira on your desktop')
        }
        body={
          unreadable ??
          (canConnect
            ? t(
                'components.jiraConnectPrompt.connectMessage',
                'Browse and start work on your assigned Jira issues directly from Tasks.'
              )
            : t(
                'components.jiraConnectPrompt.connectHint',
                'Add your Jira site in Orca desktop under Settings → Integrations, then check again.'
              ))
        }
        action={action}
      />
    </View>
  )
}
