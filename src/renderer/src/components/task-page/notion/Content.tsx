import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useMemo, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { NotionTaskDetail } from './NotionTaskDetail'
import { NotionTaskList } from './NotionTaskList'
import { NotionTaskBoard } from './NotionTaskBoard'
import { useNotionTaskDetail, useNotionTaskList } from './use-notion-tasks'
import { openNotionTaskComposer } from './open-notion-task-composer'
import { useNotionWriteBack } from './use-notion-write-back'
import { useNotionConnection } from '@/components/settings/notion/use-notion-connection'
import { NotionIcon } from '@/components/icons/NotionIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { appStoreActions } from '@/store/actions'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NotionTask } from '../../../../../shared/notion/notion-tasks'

type StartWorkspace = (task: NotionTask) => void

function openNotionSettings(): void {
  appStoreActions.openSettingsTarget({ pane: 'tasks', repoId: null })
  appStoreActions.openSettingsPage()
}

export function TaskPageNotionContent({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element {
  const t = useTranslate()
  const { accountBackedTaskSourceHostId, selectedRepos, hideTaskSource } = model
  const target = useMemo(
    () => ipcOrRuntimeTargetForHostId(accountBackedTaskSourceHostId),
    [accountBackedTaskSourceHostId]
  )
  // A single selected repo reads its own mapping; otherwise the workspace default.
  const repoId = selectedRepos.length === 1 ? selectedRepos[0].id : null
  const onHide = (): void => hideTaskSource('notion', 'Notion')

  if (!target) {
    return (
      <NotionSetupCard
        title={t('auto.components.TaskPage.notionUnavailable', 'Notion is unavailable')}
        body={t(
          'auto.components.TaskPage.notionUnavailableHint',
          'This host cannot reach Notion. Pick another task source host.'
        )}
        onHide={onHide}
      />
    )
  }
  return (
    <NotionHostContent
      key={`${accountBackedTaskSourceHostId}:${repoId}`}
      target={target}
      repoId={repoId}
      onHide={onHide}
      onStartWorkspace={(task) =>
        openNotionTaskComposer(task, selectedRepos, accountBackedTaskSourceHostId)
      }
    />
  )
}

function NotionHostContent({
  target,
  repoId,
  onHide,
  onStartWorkspace
}: {
  target: RuntimeClientTarget
  repoId: string | null
  onHide: () => void
  onStartWorkspace: StartWorkspace
}): React.JSX.Element {
  const t = useTranslate()
  const { checking, status } = useNotionConnection(target)

  if (checking) {
    return (
      <div className="mt-4 flex items-center justify-center py-14">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }
  if (!status.connected) {
    return (
      <NotionSetupCard
        title={t('auto.components.TaskPage.notionNotConnected', 'Notion is not connected')}
        body={t('auto.components.TaskPage.notionConnectHint', 'Connect Notion in Settings.')}
        onHide={onHide}
      />
    )
  }
  return (
    <ConnectedNotionTasks
      target={target}
      repoId={repoId}
      onHide={onHide}
      onStartWorkspace={onStartWorkspace}
    />
  )
}

function NotionSetupCard({
  title,
  body,
  onHide
}: {
  title: string
  body: string
  onHide: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
      <NotionIcon className="mb-4 size-8 text-muted-foreground/60" />
      <p className="text-base font-medium text-foreground">{title}</p>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">{body}</p>
      <div className="mt-5 flex gap-2">
        <Button onClick={openNotionSettings}>
          {t('auto.components.TaskPage.notionOpenSettings', 'Open Settings')}
        </Button>
        <Button variant="outline" onClick={onHide}>
          {t('auto.components.TaskPage.hideNotion', 'Hide Notion')}
        </Button>
      </div>
    </div>
  )
}

function ConnectedNotionTasks({
  target,
  repoId,
  onHide,
  onStartWorkspace
}: {
  target: RuntimeClientTarget
  repoId: string | null
  onHide: () => void
  onStartWorkspace: StartWorkspace
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [openPageId, setOpenPageId] = useState<string | null>(null)
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null)
  const [view, setView] = useState<'list' | 'board'>('list')
  const list = useNotionTaskList(target, repoId, query.trim())
  const preview = useNotionTaskDetail(target, repoId, view === 'list' ? selectedPageId : null)

  if (list.unmapped) {
    return (
      <NotionSetupCard
        title={t('auto.components.TaskPage.notionUnmapped', 'No Notion database chosen')}
        body={t(
          'auto.components.TaskPage.notionUnmappedHint',
          'Choose the database that holds your tasks in Settings.'
        )}
        onHide={onHide}
      />
    )
  }
  if (openPageId) {
    return (
      <OpenNotionTask
        target={target}
        repoId={repoId}
        pageId={openPageId}
        onBack={() => setOpenPageId(null)}
        onStartWorkspace={onStartWorkspace}
        onStatusSaved={list.reload}
      />
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="mb-2 flex flex-none gap-1">
        <Button
          variant={view === 'list' ? 'secondary' : 'ghost'}
          size="sm"
          onClick={() => setView('list')}
        >
          {t('auto.components.TaskPage.notionViewList', 'List')}
        </Button>
        <Button
          variant={view === 'board' ? 'secondary' : 'ghost'}
          size="sm"
          onClick={() => setView('board')}
        >
          {t('auto.components.TaskPage.notionViewBoard', 'Board')}
        </Button>
      </div>
      {view === 'board' ? (
        <NotionTaskBoard target={target} />
      ) : (
        <NotionTaskList
          list={list}
          query={query}
          onQueryChange={setQuery}
          onOpen={setOpenPageId}
          onReload={list.reload}
          onLoadMore={list.loadMore}
          selectedId={selectedPageId}
          onSelect={setSelectedPageId}
          previewResult={preview.result}
          onClosePreview={() => setSelectedPageId(null)}
          onReloadPreview={preview.reload}
          onOpenExternal={(url) => void openAppHttpLink(url)}
          onStartWorkspace={onStartWorkspace}
        />
      )}
    </div>
  )
}

function OpenNotionTask({
  target,
  repoId,
  pageId,
  onBack,
  onStartWorkspace,
  onStatusSaved
}: {
  target: RuntimeClientTarget
  repoId: string | null
  pageId: string
  onBack: () => void
  onStartWorkspace: StartWorkspace
  onStatusSaved: () => void
}): React.JSX.Element {
  const { result, reload, applyStatus } = useNotionTaskDetail(target, repoId, pageId)
  const writeBack = useNotionWriteBack(
    target,
    repoId,
    pageId,
    (status) => {
      applyStatus(status)
      onStatusSaved()
    },
    result?.ok ? result.task.organisationId : undefined
  )
  return (
    <NotionTaskDetail
      result={result}
      onBack={onBack}
      onReload={reload}
      onStartWorkspace={onStartWorkspace}
      onOpenExternal={(url) => void openAppHttpLink(url)}
      statusPending={writeBack.statusPending}
      onStatusChange={(optionId) => void writeBack.updateStatus(optionId)}
      onComment={writeBack.addComment}
    />
  )
}
