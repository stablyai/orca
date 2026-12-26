import type { TaskPageGroups } from '../task-page-groups'
import { JiraConnectDialog } from '@/components/integrations/task-trackers/jira-connect-dialog'
export function TaskPageJiraConnectDialog({
  groups
}: {
  groups: Pick<TaskPageGroups, 'connectDialogs'>
}): React.JSX.Element | null {
  const { jiraConnectOpen, setJiraConnectOpen } = groups.connectDialogs
  return <JiraConnectDialog open={jiraConnectOpen} onOpenChange={setJiraConnectOpen} />
}
