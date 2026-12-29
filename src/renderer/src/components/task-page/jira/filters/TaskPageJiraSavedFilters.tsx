// @protected-copy scope=file
import {
  MAX_JIRA_SAVED_FILTER_JQL_LENGTH,
  MAX_JIRA_SAVED_FILTER_NAME_LENGTH,
  MAX_JIRA_SAVED_FILTERS,
  type JiraSavedFilter
} from '../../../../../../shared/jira/jira-saved-filters'
import { useTranslate } from '@/i18n/use-translate'
import { TaskPageSavedQueryFilters } from '@/components/task-page/saved-filters/TaskPageSavedQueryFilters'

const JIRA_SAVED_FILTER_LIMITS = {
  maxFilters: MAX_JIRA_SAVED_FILTERS,
  maxNameLength: MAX_JIRA_SAVED_FILTER_NAME_LENGTH,
  maxQueryBytes: MAX_JIRA_SAVED_FILTER_JQL_LENGTH
}

type TaskPageJiraSavedFiltersProps = {
  filters: readonly JiraSavedFilter[]
  activeFilterId: string | null
  currentJql: string
  disabled?: boolean
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  onApply: (filter: JiraSavedFilter) => Promise<void>
  onCreate: (filter: { name: string; jql: string }) => Promise<void>
  onUpdate: (id: string, filter: { name: string; jql: string }) => Promise<void>
  onDelete: (id: string) => Promise<void>
}

export function TaskPageJiraSavedFilters({
  filters,
  currentJql,
  onApply,
  onCreate,
  onUpdate,
  ...rest
}: TaskPageJiraSavedFiltersProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <TaskPageSavedQueryFilters
      {...rest}
      filters={filters.map(({ id, name, jql }) => ({ id, name, query: jql }))}
      currentQuery={currentJql}
      limits={JIRA_SAVED_FILTER_LIMITS}
      fieldIdPrefix="jira"
      copy={{
        createTitle: t('auto.components.TaskPageJiraSavedFilters.4f0e55d2e5', 'Save Jira filter'),
        editTitle: t('auto.components.TaskPageJiraSavedFilters.7aef259c28', 'Edit Jira filter'),
        description: t(
          'auto.components.TaskPageJiraSavedFilters.466c1b12ce',
          'Give this JQL query a name for quick access.'
        ),
        queryLabel: t('auto.components.TaskPageJiraSavedFilters.42ce360813', 'JQL'),
        queryTooLong: t('jira.filters.tooLong', 'Shorten the JQL query.')
      }}
      onApply={async ({ id }) => {
        const filter = filters.find((item) => item.id === id)
        if (filter) {
          await onApply(filter)
        }
      }}
      onCreate={({ name, query }) => onCreate({ name, jql: query })}
      onUpdate={(id, { name, query }) => onUpdate(id, { name, jql: query })}
    />
  )
}
