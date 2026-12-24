import { useEffect, useId, useState } from 'react'
import type {
  NotionDataSourceSchema,
  NotionDataSourceSummary,
  NotionTaskSource
} from '../../../../../shared/notion/notion-task-source'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  notionGetDataSourceSchema,
  notionGetTaskMappings,
  notionListDataSources,
  notionSetTaskMapping
} from '@/runtime/notion/runtime-notion-client'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { NotionMappingFields } from './NotionMappingFields'
import { suggestNotionTaskSource } from './suggest-notion-task-source'

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Edits the mapping of one repo, or the workspace default when `repoId` is null. */
export function NotionMappingEditor({
  target,
  organisationId,
  repoId,
  emptyLabel
}: {
  target: RuntimeClientTarget
  organisationId?: string
  repoId: string | null
  emptyLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const [dataSources, setDataSources] = useState<NotionDataSourceSummary[]>([])
  const [truncated, setTruncated] = useState(false)
  const [value, setValue] = useState<NotionTaskSource | null>(null)
  const [loadedSchema, setLoadedSchema] = useState<{
    id: string
    schema: NotionDataSourceSchema
  } | null>(null)
  const [mappingRead, setMappingRead] = useState(false)
  const [listing, setListing] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const readOnlyId = useId()

  useEffect(() => {
    let cancelled = false
    setMappingRead(false)
    setListing(true)
    setError(null)
    // Notion can take seconds to list the databases; the saved choice must not wait for that.
    void notionGetTaskMappings(target, organisationId)
      .then((mappings) => {
        if (!cancelled) {
          setValue(repoId === null ? mappings.default : (mappings.repos[repoId] ?? null))
          setMappingRead(true)
        }
      })
      .catch((caught) => !cancelled && setError(errorText(caught)))
    void notionListDataSources(target, organisationId)
      .then((list) => {
        if (cancelled) {
          return
        }
        if (list.ok) {
          setDataSources(list.dataSources)
          setTruncated(list.truncated)
        } else {
          setError(list.error)
        }
      })
      .catch((caught) => !cancelled && setError(errorText(caught)))
      .finally(() => !cancelled && setListing(false))
    return () => {
      cancelled = true
    }
  }, [target, organisationId, repoId])

  const busy = saving || listing || !mappingRead
  const dataSourceId = value?.dataSourceId ?? null
  const schema = loadedSchema?.id === dataSourceId ? loadedSchema.schema : null

  useEffect(() => {
    if (!dataSourceId || loadedSchema?.id === dataSourceId) {
      return
    }
    let cancelled = false
    void notionGetDataSourceSchema(target, { organisationId, dataSourceId })
      .then((result) => {
        if (cancelled) {
          return
        }
        if (result.ok) {
          setLoadedSchema({ id: dataSourceId, schema: result.schema })
        } else {
          setError(result.error)
        }
      })
      .catch((caught) => !cancelled && setError(errorText(caught)))
    return () => {
      cancelled = true
    }
  }, [target, organisationId, dataSourceId, loadedSchema])

  const save = async (next: NotionTaskSource | null): Promise<void> => {
    const result = await notionSetTaskMapping(target, {
      organisationId,
      repoId,
      mapping: next
    })
    if (!result.ok) {
      throw new Error(result.error)
    }
    setValue(next)
  }

  const run = (task: () => Promise<void>): void => {
    setSaving(true)
    setError(null)
    void task()
      .catch((caught) => setError(errorText(caught)))
      .finally(() => setSaving(false))
  }

  const selectDataSource = (dataSource: NotionDataSourceSummary | null): void =>
    run(async () => {
      if (!dataSource) {
        return save(null)
      }
      const result = await notionGetDataSourceSchema(target, {
        organisationId,
        dataSourceId: dataSource.id
      })
      if (!result.ok) {
        throw new Error(result.error)
      }
      setLoadedSchema({ id: dataSource.id, schema: result.schema })
      const suggested = suggestNotionTaskSource(dataSource, result.schema)
      await save(value?.readOnly ? { ...suggested, readOnly: true } : suggested)
    })

  return (
    <div className="space-y-2">
      <NotionMappingFields
        dataSources={dataSources}
        schema={schema}
        value={value}
        emptyLabel={
          mappingRead
            ? emptyLabel
            : error
              ? t('components.NotionMappingEditor.unread', 'Not known')
              : t('components.NotionMappingEditor.reading', 'Checking…')
        }
        disabled={busy}
        onSelectDataSource={selectDataSource}
        onChange={(next) => run(() => save(next))}
      />
      {value ? (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <Label htmlFor={readOnlyId} variant="settings">
              {t('components.NotionMappingEditor.readOnly', 'Read-only')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'components.NotionMappingEditor.readOnlyHelp',
                'Quibo reads tasks but never changes their status or adds comments in Notion.'
              )}
            </p>
          </div>
          <Switch
            id={readOnlyId}
            checked={value.readOnly === true}
            disabled={busy}
            onCheckedChange={(checked) => {
              const { readOnly: _readOnly, ...rest } = value
              run(() => save(checked ? { ...rest, readOnly: true } : rest))
            }}
          />
        </div>
      ) : null}
      {truncated ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.NotionMappingEditor.truncated',
            'Only the first databases are listed. Share fewer with the integration to see the rest.'
          )}
        </p>
      ) : null}
      {!busy && !error && dataSources.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.NotionMappingEditor.empty',
            'No databases found. Share a database with your integration in Notion.'
          )}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
