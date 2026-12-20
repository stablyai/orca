import { useId } from 'react'
import {
  NOTION_STATUS_BUCKETS,
  type NotionDataSourceSchema,
  type NotionDataSourceSummary,
  type NotionStatusBucket,
  type NotionTaskSource
} from '../../../../../shared/notion/notion-task-source'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { suggestedStatusBuckets } from './suggest-notion-task-source'

const NONE = '__none__'

function FieldSelect({
  label,
  value,
  emptyLabel,
  options,
  disabled,
  onChange
}: {
  label: string
  value: string | null
  emptyLabel: string
  options: readonly { id: string; name: string }[]
  disabled?: boolean
  onChange: (value: string | null) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id} variant="settings" className="min-w-0">
        {label}
      </Label>
      <Select
        value={value ?? NONE}
        onValueChange={(next) => onChange(next === NONE ? null : next)}
        disabled={disabled}
      >
        <SelectTrigger id={id} size="sm" className="w-56 shrink-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{emptyLabel}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function NotionMappingFields({
  dataSources,
  schema,
  value,
  emptyLabel,
  disabled,
  onSelectDataSource,
  onChange
}: {
  dataSources: readonly NotionDataSourceSummary[]
  schema: NotionDataSourceSchema | null
  value: NotionTaskSource | null
  emptyLabel: string
  disabled?: boolean
  onSelectDataSource: (dataSource: NotionDataSourceSummary | null) => void
  onChange: (value: NotionTaskSource) => void
}): React.JSX.Element {
  const t = useTranslate()
  const notMapped = t('components.NotionMappingFields.notMapped', 'Not mapped')
  const status = schema?.statusProperties.find((entry) => entry.id === value?.statusPropertyId)
  const bucketNames: Record<NotionStatusBucket, string> = {
    todo: t('components.NotionMappingFields.todo', 'To do'),
    in_progress: t('components.NotionMappingFields.inProgress', 'In progress'),
    done: t('components.NotionMappingFields.done', 'Done')
  }
  const buckets = NOTION_STATUS_BUCKETS.map((id) => ({ id, name: bucketNames[id] }))
  // Keeps a saved database selectable when the list no longer returns it.
  const databases =
    value && !dataSources.some((entry) => entry.id === value.dataSourceId)
      ? [{ id: value.dataSourceId, name: value.dataSourceName }, ...dataSources]
      : dataSources

  return (
    <div className="space-y-2">
      <FieldSelect
        label={t('components.NotionMappingFields.database', 'Database')}
        value={value?.dataSourceId ?? null}
        emptyLabel={emptyLabel}
        options={databases}
        disabled={disabled}
        onChange={(id) => onSelectDataSource(databases.find((entry) => entry.id === id) ?? null)}
      />
      {value && schema ? (
        <>
          <FieldSelect
            label={t('components.NotionMappingFields.status', 'Status property')}
            value={value.statusPropertyId}
            emptyLabel={notMapped}
            options={schema.statusProperties}
            disabled={disabled}
            onChange={(id) =>
              onChange({
                ...value,
                statusPropertyId: id,
                statusBuckets: suggestedStatusBuckets(
                  schema.statusProperties.find((entry) => entry.id === id)
                )
              })
            }
          />
          <FieldSelect
            label={t('components.NotionMappingFields.assignee', 'Assignee property')}
            value={value.assigneePropertyId}
            emptyLabel={notMapped}
            options={schema.peopleProperties}
            disabled={disabled}
            onChange={(id) => onChange({ ...value, assigneePropertyId: id })}
          />
          <FieldSelect
            label={t('components.NotionMappingFields.priority', 'Priority property')}
            value={value.priorityPropertyId}
            emptyLabel={notMapped}
            options={schema.selectProperties}
            disabled={disabled}
            onChange={(id) => onChange({ ...value, priorityPropertyId: id })}
          />
          {status ? (
            <div className="space-y-2 border-l border-border/50 pl-3">
              <p className="text-xs text-muted-foreground">
                {t('components.NotionMappingFields.statuses', 'Task status for each option')}
              </p>
              {status.options.map((option) => (
                <FieldSelect
                  key={option.id}
                  label={option.name}
                  value={value.statusBuckets[option.id] ?? null}
                  emptyLabel={notMapped}
                  options={buckets}
                  disabled={disabled}
                  onChange={(bucket) => {
                    const statusBuckets = { ...value.statusBuckets }
                    const next = NOTION_STATUS_BUCKETS.find((id) => id === bucket)
                    if (next) {
                      statusBuckets[option.id] = next
                    } else {
                      delete statusBuckets[option.id]
                    }
                    onChange({ ...value, statusBuckets })
                  }}
                />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
