import type { TaskPageGroups } from './task-page-groups'
import { TaskPageListChrome } from './ListChrome'
import { TaskPageContent } from './Content'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
export function TaskPageFrame({ groups }: { groups: TaskPageGroups }): React.JSX.Element | null {
  return (
    <RailPage>
      <TaskPageListChrome groups={groups} />
      <RailPageBody>
        <TaskPageContent groups={groups} />
      </RailPageBody>
    </RailPage>
  )
}
