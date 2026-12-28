import type { TaskPageGroups } from './task-page-groups'
import { TaskPageListChrome } from './ListChrome'
import { TaskPageContent } from './Content'
import { TaskPageNoConnectedSource } from './NoConnectedSource'
import { useTaskProviderConnections } from '@/components/feature-wall/setup/integrations/use-integration-connection-status'
import { areAllTaskProvidersDisconnected } from '../../../../shared/work-items/task-providers'
import { RailPage, RailPageBody, RAIL_PAGE_GUTTER_X } from '@/components/rail-page/RailPage'
export function TaskPageFrame({ groups }: { groups: TaskPageGroups }): React.JSX.Element | null {
  const taskProviderConnections = useTaskProviderConnections(groups.repoScope.selectedRepos)
  // Why: a connected saved default can be restored outside the preferred list; pending sources keep the page.
  const noTaskProviderConnected = areAllTaskProvidersDisconnected(
    [
      ...groups.listOptions.preferredVisibleTaskProviders,
      ...groups.listOptions.visibleTaskProviders
    ],
    taskProviderConnections
  )
  return (
    <RailPage>
      {noTaskProviderConnected ? (
        <RailPageBody className={RAIL_PAGE_GUTTER_X}>
          <TaskPageNoConnectedSource />
        </RailPageBody>
      ) : (
        <>
          <TaskPageListChrome groups={groups} />
          <RailPageBody>
            <TaskPageContent groups={groups} />
          </RailPageBody>
        </>
      )}
    </RailPage>
  )
}
