import { Button } from '@/components/ui/button'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { useTranslate } from '@/i18n/use-translate'
import { getConnectStepState, type ConnectStepProps } from './task-source-setup-state'

export function CodeHostSetupSteps(
  props: ConnectStepProps & {
    providerLabel: string
    unavailable?: boolean
    authUnverified?: boolean
    onOpenIntegrations: () => void
    onRetryConnection: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const shouldRecheck = props.unavailable || props.authUnverified
  const connectionDescription = props.authUnverified
    ? t('settings.privacyMode.authUnverified', 'Authentication unverified')
    : props.unavailable
      ? t(
          'auto.components.settings.TasksPane.connectionCheckUnavailable',
          "Orca couldn't check this connection. Try again, or open Integrations for setup details."
        )
      : t(
          'auto.components.settings.TasksPane.connectCodeHostDescription',
          'Install and authenticate the CLI under Integrations so Orca can load issues.'
        )

  return (
    <ol className="divide-y divide-border/50">
      <TaskSourceStepRow
        index={1}
        state={getConnectStepState(props)}
        title={t(
          'auto.components.settings.TasksPane.connectProviderTitle',
          'Connect {{provider}}',
          { provider: props.providerLabel }
        )}
        description={connectionDescription}
        action={
          <Button
            type="button"
            size="sm"
            variant={props.connected ? 'outline' : 'default'}
            onClick={shouldRecheck ? props.onRetryConnection : props.onOpenIntegrations}
          >
            {shouldRecheck
              ? t('auto.components.settings.TasksPane.retryConnection', 'Try again')
              : props.connected
                ? t('auto.components.settings.TasksPane.openIntegrations', 'Integrations')
                : t(
                    'auto.components.settings.TasksPane.connectInIntegrations',
                    'Open Integrations'
                  )}
          </Button>
        }
      />
      <TaskSourceShowInTasksStep
        index={2}
        providerLabel={props.providerLabel}
        visible={props.visible}
        canHide={props.canHide}
        onToggleVisible={props.onToggleVisible}
      />
    </ol>
  )
}
