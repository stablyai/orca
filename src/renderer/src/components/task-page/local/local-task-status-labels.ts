import type { LocalTaskStatus } from '../../../../../shared/work-items/local-task'
import type { Translate } from '@/i18n/use-translate'

export function localTaskStatusLabel(status: LocalTaskStatus, t: Translate): string {
  switch (status) {
    case 'todo':
      return t('auto.components.TaskPage.localStatusTodo', 'To do')
    case 'in-progress':
      return t('auto.components.TaskPage.localStatusInProgress', 'In progress')
    case 'done':
      return t('auto.components.TaskPage.localStatusDone', 'Done')
  }
}
