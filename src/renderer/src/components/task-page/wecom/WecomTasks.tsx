import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { WecomSheetForm } from './WecomSheetForm'
import { WecomTaskDetail } from './WecomTaskDetail'
import type {
  WecomSmartsheetConfig,
  WecomTask,
  WecomTaskPage
} from '../../../../../shared/wecom/wecom-smartsheet'

export function WecomTasks(): React.JSX.Element {
  const t = useTranslate()
  const config = useAppStore((state) => state.settings?.wecomSmartsheet)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const [page, setPage] = useState<WecomTaskPage>({ tasks: [], nextCursor: null })
  const [busy, setBusy] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<WecomTask | null>(null)
  const [refresh, setRefresh] = useState(0)
  const desktop = !isWebClientLocation() && Boolean(window.api.wecom)
  useEffect(() => {
    if (!config || !desktop) {
      return
    }
    let cancelled = false
    setPage({ tasks: [], nextCursor: null })
    setSelected(null)
    setBusy(true)
    setError(null)
    void window.api
      .wecom!.listTasks({ config })
      .then(
        (result) => {
          if (!cancelled) {
            setPage(result)
          }
        },
        (failure) => {
          if (!cancelled) {
            setError(failure instanceof Error ? failure.message : String(failure))
          }
        }
      )
      .finally(() => {
        if (!cancelled) {
          setBusy(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [config, desktop, refresh])

  const connect = async (nextConfig: WecomSmartsheetConfig): Promise<void> => {
    setConnecting(true)
    try {
      await window.api.wecom!.listTasks({ config: nextConfig })
      await updateSettings({ wecomSmartsheet: nextConfig })
      setEditing(false)
    } finally {
      setConnecting(false)
    }
  }
  const loadMore = async (): Promise<void> => {
    if (!config || !page.nextCursor || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.api.wecom!.listTasks({ config, cursor: page.nextCursor })
      setPage((previous) => ({
        tasks: [
          ...new Map([...previous.tasks, ...result.tasks].map((task) => [task.id, task])).values()
        ],
        nextCursor: result.nextCursor === page.nextCursor ? null : result.nextCursor
      }))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }
  if (!desktop) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {t(
          'tasks.wecom.desktopOnly',
          'WeCom smart sheets currently use the local desktop CLI. Open this task source in the desktop app.'
        )}
      </p>
    )
  }
  return (
    <RailPageScroll>
      {!config || editing ? (
        <WecomSheetForm
          config={config}
          busy={busy || connecting}
          onConnect={connect}
          onCancel={config ? () => setEditing(false) : undefined}
        />
      ) : (
        <div className="flex flex-col gap-3 p-4" aria-busy={busy}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="truncate text-sm font-semibold">{config.sheetTitle}</h2>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setRefresh((value) => value + 1)}
              >
                {t('tasks.wecom.refresh', 'Refresh')}
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(true)}>
                {t('tasks.wecom.configure', 'Configure')}
              </Button>
            </div>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {busy ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t('tasks.wecom.loading', 'Loading tasks…')}
            </p>
          ) : null}
          {!busy && !error && page.tasks.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('tasks.wecom.empty', 'No tasks in this sheet.')}
            </p>
          ) : null}
          <div className="divide-y divide-border rounded-md border border-border">
            {page.tasks.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() => setSelected(task)}
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1 truncate">{task.title}</span>
                <span className="max-w-40 truncate text-xs text-muted-foreground">
                  {task.assignee}
                </span>
                <span className="max-w-32 truncate text-xs text-muted-foreground">
                  {task.status}
                </span>
              </button>
            ))}
          </div>
          {page.nextCursor ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                void loadMore()
              }}
            >
              {t('tasks.wecom.loadMore', 'Load more')}
            </Button>
          ) : null}
          <WecomTaskDetail task={selected} url={config.url} onClose={() => setSelected(null)} />
        </div>
      )}
    </RailPageScroll>
  )
}
