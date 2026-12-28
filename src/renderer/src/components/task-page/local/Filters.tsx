import { Plus } from 'lucide-react'
import { RailPagePrimaryButton } from '@/components/rail-page/RailPageHeader'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { TaskPageListBands, type TaskPageListBandsGroups } from '../ListBands'
import type { TaskPageGroups } from '../task-page-groups'

export function TaskPageLocalFilters({
  groups
}: {
  groups: Pick<TaskPageGroups, 'localTasks'> & TaskPageListBandsGroups
}): React.JSX.Element {
  const t = useTranslate()
  const {
    localTasks,
    localTaskProjects,
    localTaskProject,
    setLocalTaskProjectId,
    openLocalTaskEditor
  } = groups.localTasks
  return (
    <TaskPageListBands
      groups={groups}
      scope={
        localTaskProject ? (
          <Select value={localTaskProject.id} onValueChange={setLocalTaskProjectId}>
            <SelectTrigger
              size="xs"
              aria-label={t('auto.components.TaskPage.localProjectLabel', 'Project')}
              className="max-w-55 min-w-0"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {localTaskProjects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null
      }
      actions={
        <RailPagePrimaryButton
          label={t('common.new', 'New')}
          aria-label={t('auto.components.TaskPage.localNewTask', 'New local task')}
          disabled={localTasks === null}
          icon={<Plus className="size-3.5" />}
          onClick={() => openLocalTaskEditor(null)}
        />
      }
    />
  )
}
