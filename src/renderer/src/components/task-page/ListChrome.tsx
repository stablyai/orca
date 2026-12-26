import type { TaskPageGroups } from './task-page-groups'
import { cn } from '@/lib/class-names'
import { TaskPageGitHubListChrome } from './github/listing/Filters'
import { TaskPageProviderFilters } from './ProviderFilters'

type Props = { groups: TaskPageGroups }

export function TaskPageListChrome({ groups }: Props): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex shrink-0 flex-col',
        groups.listChrome.taskPageListChromeHidden && 'hidden'
      )}
    >
      {groups.sourceState.taskSource === 'github' ? (
        <TaskPageGitHubListChrome groups={groups} />
      ) : (
        <TaskPageProviderFilters groups={groups} />
      )}
    </div>
  )
}
