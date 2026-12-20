import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { getConnectStepState, type ConnectStepProps } from './task-source-setup-state'
import { useTranslate } from '@/i18n/use-translate'

export function NotionSetupSteps({
  visible,
  canHide,
  onToggleVisible,
  connected,
  checking
}: ConnectStepProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <ol className="divide-y divide-border/50">
      <TaskSourceStepRow
        index={1}
        state={getConnectStepState({ visible, canHide, onToggleVisible, connected, checking })}
        title={t('auto.components.settings.TaskSourceNotionSetup.connectTitle', 'Connect Notion')}
        description={t(
          'auto.components.settings.TaskSourceNotionSetup.connectUnavailable',
          'Not connected. Connecting Notion is not available yet.'
        )}
      />
      <TaskSourceShowInTasksStep
        index={2}
        providerLabel={t('auto.components.settings.TasksPane.notion', 'Notion')}
        visible={visible}
        canHide={canHide}
        onToggleVisible={onToggleVisible}
      />
    </ol>
  )
}
