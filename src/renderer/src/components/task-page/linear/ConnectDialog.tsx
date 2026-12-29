import type { TaskPageGroups } from '../task-page-groups'
import { useTranslate } from '@/i18n/use-translate'
import { LinearApiKeyDialog } from '@/components/integrations/task-trackers/linear-api-key-dialog'
export function TaskPageLinearConnectDialog({
  groups
}: {
  groups: Pick<TaskPageGroups, 'accountScope' | 'connectDialogs' | 'composerActions'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { selectedLinearWorkspace } = groups.accountScope
  const { linearConnectOpen, setLinearConnectOpen } = groups.connectDialogs
  const { handleLinearAccessConnected } = groups.composerActions
  return (
    <LinearApiKeyDialog
      open={linearConnectOpen}
      onOpenChange={setLinearConnectOpen}
      workspace={selectedLinearWorkspace}
      connectLabel={
        selectedLinearWorkspace
          ? t('taskProviders.linear.updateAccess', 'Update access')
          : t('taskProviders.linear.addAccess', 'Add Linear access')
      }
      onConnected={handleLinearAccessConnected}
    />
  )
}
