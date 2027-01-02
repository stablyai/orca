import { JiraConnectDialog } from '@/components/integrations/task-trackers/jira-connect-dialog'
import type { PickedJiraConnection } from '../integrations/picked-integration-connections'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { TrackerAccessButton, useHostDialogOpen } from './TrackerAccessButton'
import { useTranslate } from '@/i18n/use-translate'
import { getConnectStepState, type ConnectStepProps } from './task-source-setup-state'

export function JiraSetupSteps(
  props: ConnectStepProps & {
    picked?: PickedJiraConnection
    onConnected: () => void
    onOpenIntegrations: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const { picked } = props
  const [dialogOpen, setDialogOpen] = useHostDialogOpen(picked?.hostKey)

  return (
    <>
      <ol className="divide-y divide-border/50">
        <TaskSourceStepRow
          index={1}
          state={getConnectStepState(props)}
          title={t('auto.components.settings.TasksPane.connectJiraTitle', 'Connect Jira')}
          description={
            picked?.unreachableNote ??
            picked?.writeBlockedNote ??
            t(
              'auto.components.settings.TasksPane.connectJiraDescription',
              'Add a Jira Cloud site or self-hosted instance with an API token or PAT.'
            )
          }
          action={
            <TrackerAccessButton
              picked={picked}
              connected={props.connected}
              manageLabel={t('auto.components.settings.TasksPane.manageJira', 'Manage keys')}
              addLabel={t('auto.components.settings.TasksPane.addJira', 'Add Jira access')}
              onManage={props.onOpenIntegrations}
              onAdd={() => setDialogOpen(true)}
            />
          }
        />
        <TaskSourceShowInTasksStep
          index={2}
          providerLabel={t('auto.components.settings.TasksPane.6b23a34f6d', 'Jira')}
          visible={props.visible}
          canHide={props.canHide}
          onToggleVisible={props.onToggleVisible}
        />
      </ol>
      <JiraConnectDialog
        // Typed credentials and a pending answer belong to the host the dialog was opened for.
        key={picked?.hostKey}
        host={picked?.dialogHost}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onConnected={props.onConnected}
      />
    </>
  )
}
