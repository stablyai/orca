import { JiraConnectDialog } from '@/components/integrations/task-trackers/jira-connect-dialog'
import { useShownJiraConnection } from '@/components/integrations/task-trackers/jira-integration-card'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow, TrackerAccessButton, useHostDialogOpen } from './TaskSourceStepRow'
import { useTranslate } from '@/i18n/use-translate'
import { getConnectStepState, type ConnectStepProps } from './task-source-setup-state'

export function JiraSetupSteps(
  props: ConnectStepProps & { onOpenIntegrations: () => void }
): React.JSX.Element {
  const t = useTranslate()
  const access = useShownJiraConnection()
  const [dialogOpen, setDialogOpen] = useHostDialogOpen(access.hostKey)

  return (
    <>
      <ol className="divide-y divide-border/50">
        <TaskSourceStepRow
          index={1}
          state={getConnectStepState(props)}
          title={t('auto.components.settings.TasksPane.connectJiraTitle', 'Connect Jira')}
          description={t(
            'auto.components.settings.TasksPane.connectJiraDescription',
            'Add a Jira Cloud site or self-hosted instance with an API token or PAT.'
          )}
          note={access.unreachableNote ?? access.writeBlockedNote}
          action={
            <TrackerAccessButton
              access={access}
              connected={props.connected}
              onClick={props.connected ? props.onOpenIntegrations : () => setDialogOpen(true)}
            >
              {props.connected
                ? t('auto.components.settings.TasksPane.manageJira', 'Manage keys')
                : t('auto.components.settings.TasksPane.addJira', 'Add Jira access')}
            </TrackerAccessButton>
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
        key={access.hostKey}
        host={access.dialogHost}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onConnected={access.dialogHost ? undefined : access.recheck}
      />
    </>
  )
}
