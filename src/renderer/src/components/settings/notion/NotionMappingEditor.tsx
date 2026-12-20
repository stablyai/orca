import { useEffect, useState } from 'react'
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
import { NotionMappingFields } from './NotionMappingFields'
import { suggestNotionTaskSource } from './suggest-notion-task-source'

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Edits the mapping of one repo, or the workspace default when `repoId` is null. */
export function NotionMappingEditor({
  target,
  repoId,
  emptyLabel
}: {
  target: RuntimeClientTarget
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
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setBusy(true)
    setError(null)
    void Promise.all([notionGetTaskMappings(target), notionListDataSources(target)])
      .then(([mappings, list]) => {
        if (cancelled) {
          return
        }
        setValue(repoId === null ? mappings.default : (mappings.repos[repoId] ?? null))
        if (list.ok) {
          setDataSources(list.dataSources)
          setTruncated(list.truncated)
        } else {
          setError(list.error)
        }
      })
      .catch((caught) => !cancelled && setError(errorText(caught)))
      .finally(() => !cancelled && setBusy(false))
    return () => {
      cancelled = true
    }
  }, [target, repoId])

  const dataSourceId = value?.dataSourceId ?? null
  const schema = loadedSchema?.id === dataSourceId ? loadedSchema.schema : null

  useEffect(() => {
    if (!dataSourceId || loadedSchema?.id === dataSourceId) {
      return
    }
    let cancelled = false
    void notionGetDataSourceSchema(target, dataSourceId)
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
  }, [target, dataSourceId, loadedSchema])

  const save = async (next: NotionTaskSource | null): Promise<void> => {
    const result = await notionSetTaskMapping(target, { repoId, mapping: next })
    if (!result.ok) {
      throw new Error(result.error)
    }
    setValue(next)
  }

  const run = (task: () => Promise<void>): void => {
    setBusy(true)
    setError(null)
    void task()
      .catch((caught) => setError(errorText(caught)))
      .finally(() => setBusy(false))
  }

  const selectDataSource = (dataSource: NotionDataSourceSummary | null): void =>
    run(async () => {
      if (!dataSource) {
        return save(null)
      }
      const result = await notionGetDataSourceSchema(target, dataSource.id)
      if (!result.ok) {
        throw new Error(result.error)
      }
      setLoadedSchema({ id: dataSource.id, schema: result.schema })
      await save(suggestNotionTaskSource(dataSource, result.schema))
    })

  return (
    <div className="space-y-2">
      <NotionMappingFields
        dataSources={dataSources}
        schema={schema}
        value={value}
        emptyLabel={emptyLabel}
        disabled={busy}
        onSelectDataSource={selectDataSource}
        onChange={(next) => run(() => save(next))}
      />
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
