import { useEffect, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { getTaskSourceCacheScope } from '#shared/work-items/task-source-context'
import { getTaskProjectPickerGroups } from '#shared/work-items/task-repo-selection'
import { larkListGuid } from '#shared/work-items/lark-links'
import type { LarkSession, LarkTask } from '#shared/work-items/lark-tasks'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { RailPageBody } from '@/components/rail-page/RailPage'
import { RailPagePrimaryButton, RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { RailPageViews } from '@/components/rail-page/RailPageToolbar'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { LarkIcon } from '@/components/icons/LarkIcon'
import type { TaskPageGroups } from '../task-page-groups'
import { TaskPageListBands } from '../ListBands'
import { LarkBoard, LarkTaskRows } from './LarkTaskRows'
import { LarkListPicker } from './LarkListPicker'
import { LarkCreateDialog, LarkTaskSheet } from './LarkTaskDialogs'
import { LarkFeedback } from './LarkFeedback'
import { useLarkRead, useLarkSession } from './use-lark-tasks'

type Props = { groups: TaskPageGroups }

function useListView() {
  const [view, setView] = useState<'board' | 'list'>('board')
  const [filter, setFilter] = useState<'open' | 'completed'>('open')
  return { view, setView, filter, setFilter }
}

export default function LarkTasks({ groups }: Props) {
  const t = useTranslate()
  const session = useLarkSession()
  const listView = useListView()
  const activeRepoId = useAppStoreKey('activeRepoId')
  const preselected = groups.taskPage.pageData.preselectedRepoId ?? activeRepoId
  const { repos } = groups.repoCatalog
  const projects = useMemo(() => getTaskProjectPickerGroups(repos), [repos])
  const [picked, setPicked] = useState<string>()
  const project =
    projects.find((p) => p.projectKey === picked) ??
    projects.find((p) => p.sources.some((repo) => repo.id === preselected)) ??
    projects[0]
  if (!session.result?.ok) {
    return (
      <>
        <TaskPageListBands groups={groups} />
        <RailPageBody className="items-center justify-center">
          <LarkIcon className="size-8 text-muted-foreground" />
          <LarkFeedback error={session.result?.errorCode} retry={session.reload} />
        </RailPageBody>
      </>
    )
  }
  const user = session.result.data
  const projectId = project?.projectKey ?? 'inbox'
  return (
    <ProjectTasks
      key={JSON.stringify([user.account, projectId])}
      groups={groups}
      session={user}
      listView={listView}
      projectId={projectId}
      refresh={session.reload}
      projectPicker={
        project && (
          <Select value={projectId} onValueChange={setPicked}>
            <SelectTrigger
              size="xs"
              className="min-w-0 max-w-48"
              aria-label={t('auto.components.TaskPage.00022ec0ba', 'Project')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {projects.map(({ projectKey, repo }) => (
                <SelectItem key={projectKey} value={projectKey}>
                  {repo.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
    />
  )
}

function storedList(key: string): string | null {
  try {
    return larkListGuid(localStorage.getItem(key) ?? '')
  } catch {
    return null
  }
}

function ProjectTasks({
  groups,
  session,
  listView,
  projectId,
  projectPicker,
  refresh
}: Props & {
  session: LarkSession
  listView: ReturnType<typeof useListView>
  projectId: string
  projectPicker: React.ReactNode
  refresh: () => void
}) {
  const t = useTranslate()
  const { view, setView, filter, setFilter } = listView
  const storageKey = `orca.lark.tasklist.${JSON.stringify([session.account, projectId])}`
  const [guid, setGuid] = useState(() => storedList(storageKey))
  const lookup = useMemo(() => (guid ? { op: 'list' as const, list: guid } : null), [guid])
  const { result, reload } = useLarkRead(lookup)
  const list = result?.ok ? result.data : null
  const [dialog, setDialog] = useState<'create' | LarkTask | null>(null)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (list) {
      try {
        localStorage.setItem(storageKey, list.guid)
      } catch {
        // The selection still works for this visit without browser storage.
      }
    }
  }, [storageKey, list])

  const scope =
    list &&
    getTaskSourceCacheScope({
      provider: 'lark',
      hostId: 'local',
      projectId,
      accountLabel: session.account,
      providerIdentity: { provider: 'lark', tasklistGuid: list.guid }
    })
  const createLabel = t('larkTasks.create', 'New task')
  const props = { list: list?.guid ?? '', completed: filter === 'completed', onSelect: setDialog }
  const dialogProps = {
    account: session.account,
    onClose: () => setDialog(null),
    onSaved: () => {
      if (dialog === 'create') {
        setFilter('open')
      }
      setDialog(null)
      setRevision((n) => n + 1)
    }
  }
  const picker = (
    <LarkListPicker name={list?.name} onPick={(id) => (id === guid ? reload() : setGuid(id))} />
  )
  const busy = !!guid && !result
  return (
    <>
      <TaskPageListBands
        groups={groups}
        scope={projectPicker}
        actions={
          <>
            <RailPageRefreshButton
              label={t('larkTasks.refresh', 'Refresh Lark tasks')}
              busy={busy}
              onRefresh={refresh}
            />
            {list && (
              <RailPagePrimaryButton
                icon={<Plus />}
                label={createLabel}
                aria-label={createLabel}
                onClick={() => setDialog('create')}
              />
            )}
          </>
        }
        views={
          list && (
            <RailPageViews
              label={t('larkTasks.view', 'View')}
              value={view}
              onValueChange={setView}
              items={[
                { value: 'board', label: t('auto.components.TaskPage.d747aed72f', 'Board') },
                { value: 'list', label: t('auto.components.TaskPage.a6f7e93d7f', 'List') }
              ]}
            />
          )
        }
        controls={
          list && (
            <>
              {picker}
              <Select
                value={filter}
                onValueChange={(value) => setFilter(value === 'completed' ? 'completed' : 'open')}
              >
                <SelectTrigger
                  size="xs"
                  aria-label={t('auto.components.TaskPage.154b0fa623', 'Status')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="open">{t('larkTasks.open', 'Open')}</SelectItem>
                  <SelectItem value="completed">
                    {t('auto.components.TaskPage.issueStateCompleted', 'Completed')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </>
          )
        }
      />
      <RailPageBody key={JSON.stringify([scope, filter, revision])}>
        {list ? (
          <>
            {view === 'board' ? <LarkBoard {...props} /> : <LarkTaskRows {...props} />}
            {dialog === 'create' ? (
              <LarkCreateDialog list={list} {...dialogProps} />
            ) : (
              dialog && <LarkTaskSheet list={list} task={dialog} {...dialogProps} />
            )}
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <LarkIcon className="size-8 text-muted-foreground" />
            <h2 className="text-base font-semibold">
              {t('larkTasks.setup', 'Choose a Lark task list')}
            </h2>
            {session.userName && (
              <p className="text-sm text-muted-foreground">
                {t('larkTasks.signedIn', 'Signed in as {{name}}', { name: session.userName })}
              </p>
            )}
            {guid && (
              <LarkFeedback
                error={result && !result.ok ? result.errorCode : undefined}
                retry={reload}
              />
            )}
            {picker}
          </div>
        )}
      </RailPageBody>
    </>
  )
}
