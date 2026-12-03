import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkflowReleaseKey } from '../../../../shared/pipelines/v3/workflow-contract'
import { CanvasChoice } from './PipelineCanvasFields'
import {
  readWorkflowRelease,
  readWorkflowReleases,
  type WorkflowRelease,
  type WorkflowReleasePage
} from './pipeline-workflow-catalog'

export type PublishedCommandPin = {
  kind: 'published'
  key: WorkflowReleaseKey
  digest: string
  stageId: string
}

export function PipelinePublishedCommandPicker({
  projectId,
  runtimeId,
  current,
  disabled,
  onUse
}: {
  projectId: string
  runtimeId: string
  current?: string
  disabled?: boolean
  onUse: (pin: PublishedCommandPin, release: WorkflowRelease) => string | undefined
}) {
  const t = useTranslate()
  const [rows, setRows] = useState<PublishedCommandPin[]>([])
  const [next, setNext] = useState<WorkflowReleasePage['next']>()
  const [loading, setLoading] = useState(false)
  const [listed, setListed] = useState(false)
  const [selected, setSelected] = useState('')
  const [loaded, setLoaded] = useState<{ runtimeId: string; release: WorkflowRelease }>()
  const [error, setError] = useState('')
  const pin = rows.find(({ digest, stageId }) => `${digest}:${stageId}` === selected)
  const release =
    loaded &&
    pin &&
    loaded.release.key.projectId === projectId &&
    loaded.runtimeId === runtimeId &&
    loaded.release.digest === pin.digest
      ? loaded.release
      : undefined

  function readPage(after?: WorkflowReleasePage['next']) {
    setLoading(true)
    setError('')
    void readWorkflowReleases(projectId, runtimeId, after)
      .then((page) => {
        const pins = page.releases
          .filter(({ key }) => key.projectId === projectId)
          .flatMap(({ key, digest, commandStageIds }) =>
            (commandStageIds ?? []).map((stageId) => ({
              kind: 'published' as const,
              key,
              digest,
              stageId
            }))
          )
        setRows((previous) => (after ? [...previous, ...pins] : pins))
        setNext(page.next)
        setListed(true)
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (!pin) {
      return
    }
    let active = true
    void readWorkflowRelease(pin, runtimeId).then(
      (result) => {
        if (active) {
          setLoaded({ runtimeId, release: result })
        }
      },
      (cause) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
    )
    return () => {
      active = false
    }
  }, [pin, runtimeId])

  return (
    <details
      open
      className="space-y-2 rounded-md border p-2"
      onToggle={(event) => {
        if (event.currentTarget.open && !listed && !loading) {
          readPage()
        }
      }}
    >
      <summary className="cursor-pointer text-sm font-medium">
        {t('pipelines.command.reuse', 'Reuse a published Command')}
      </summary>
      {rows.length > 0 && (
        <>
          <CanvasChoice
            label={t('pipelines.command.publishedCommand', 'Published Command')}
            value={selected || current || ''}
            placeholder={t('pipelines.command.selectPublished', 'Choose a published stage')}
            options={rows.map(
              ({ key, digest, stageId }) =>
                [`${digest}:${stageId}`, `${key.id} · v${key.version} · ${stageId}`] as const
            )}
            onChange={(value) => {
              setSelected(value)
              setError('')
            }}
            disabled={disabled}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || !release || selected === current}
            onClick={() => {
              if (pin && release) {
                setError(onUse(pin, release) ?? '')
              }
            }}
          >
            {t('pipelines.command.usePublished', 'Use exact version')}
          </Button>
        </>
      )}
      {loading && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('pipelines.command.loading', 'Loading published Commands…')}
        </p>
      )}
      {next && (
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || loading}
          onClick={() => readPage(next)}
        >
          {t('pipelines.loadMoreTemplates', 'Load more templates')}
        </Button>
      )}
      {!loading && listed && !next && !rows.length && (
        <p className="text-xs text-muted-foreground">
          {t('pipelines.command.noPublished', 'This project has no published Commands yet.')}
        </p>
      )}
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </details>
  )
}
