import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { useTranslate } from '@/i18n/use-translate'
import { getConnectStepState, type ConnectStepProps } from './task-source-setup-state'

export function CodeHostSetupSteps(
  props: ConnectStepProps & {
    providerLabel: string
    unavailable?: boolean
    /** Why a picked host gave no answer. */
    unavailableNote?: ReactNode
    onOpenIntegrations: () => void
    /** Null when a retry cannot reach anything, such as a server that is no longer saved. */
    onRetryConnection: (() => void) | null
  }
): React.JSX.Element {
  const t = useTranslate()
  const connectionDescription = props.unavailable
    ? (props.unavailableNote ??
      t(
        'auto.components.settings.TasksPane.connectionCheckUnavailable',
        "Orca couldn't check this connection. Try again, or open Integrations for setup details."
      ))
    : t(
        'auto.components.settings.TasksPane.connectCodeHostDescription',
        'Install and authenticate the CLI under Integrations so Orca can load issues.'
      )

  const onConnectAction = props.unavailable ? props.onRetryConnection : props.onOpenIntegrations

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
          onConnectAction ? (
            <Button
              type="button"
              size="sm"
              variant={props.connected ? 'outline' : 'default'}
              onClick={onConnectAction}
            >
              {props.unavailable
                ? t('auto.components.settings.TasksPane.retryConnection', 'Try again')
                : props.connected
                  ? t('auto.components.settings.TasksPane.openIntegrations', 'Integrations')
                  : t(
                      'auto.components.settings.TasksPane.connectInIntegrations',
                      'Open Integrations'
                    )}
            </Button>
          ) : null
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
