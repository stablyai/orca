import { useCallback, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { useAllAgentPaneThreads } from '../../activity/threads/use-agent-pane-threads'
import { SidebarSectionSplit } from '../SidebarBotsSplit'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { sidebarThreads, workerThread } from './sidebar-threads'
import { isHomeThread } from './thread-groups'
import { NewThreadButton, ThreadDestinationPicker } from './ThreadDestinationPicker'
import { ThreadDisplayMenu, useThreadGroupBy } from './ThreadDisplayMenu'
import { useThreadHistory } from './thread-history'
import { ThreadList } from './ThreadList'
import { ThreadRow } from './ThreadRow'
import { useBotWorkspaceCheck } from './use-bot-workspace-check'
import { useDeleteThread } from './use-delete-thread'
import { useFrontThreadKeys } from './use-front-thread-keys'
import { useThreadMoveFocus } from './use-thread-move-focus'
import { useThreadOpening } from './use-thread-opening'

const FOLD_KEY = 'threads-section'

export default function SidebarThreads({
  onOpen,
  visible,
  standalone,
  projectsCollapsed,
  projectsFirst
}: {
  onOpen: () => void
  visible: boolean
  standalone: boolean
  projectsCollapsed: boolean
  projectsFirst: boolean
}) {
  const t = useTranslate()
  const savedHeight = useAppStoreKey('sidebarThreadsHeight')
  const botsFolded = useAppStoreKey(
    'collapsedGroups',
    (groups) => projectsCollapsed && groups.has(BOTS_GROUP_KEY)
  )
  const folded = useAppStoreKey('collapsedGroups', (groups) => !standalone && groups.has(FOLD_KEY))
  const collapsedGroups = useAppStoreKey('collapsedGroups')
  const groupBy = useThreadGroupBy()
  const { allThreads, storeData } = useAllAgentPaneThreads({ inbox: true })
  const frontKeys = useFrontThreadKeys(visible && !folded)
  const isBotWorkspace = useBotWorkspaceCheck()
  const names = useStructuredChatTabNames()
  const live = useMemo(
    () =>
      sidebarThreads(
        { allThreads, storeData },
        names,
        t('threads.untitled', 'New thread'),
        isBotWorkspace
      ),
    [allThreads, storeData, names, t, isBotWorkspace]
  )
  const orchestration = storeData.runtimeAgentOrchestrationByPaneKey
  const workers = useMemo(
    () => allThreads.filter((thread) => workerThread(thread, orchestration)),
    [allThreads, orchestration]
  )
  const history = useThreadHistory(live, storeData, isBotWorkspace, workers)
  const { threads, doneThreads } = history
  const { listRef, restoreFocusAfterMove } = useThreadMoveFocus(threads, doneThreads)
  const toggleFold = useCallback(() => appStoreActions.toggleCollapsedGroup(FOLD_KEY), [])
  const toggleGroup = useCallback(
    (collapseKey: string) => appStoreActions.toggleCollapsedGroup(collapseKey),
    []
  )
  const { busy, launch, open, cancelReopen } = useThreadOpening({
    visible,
    folded,
    toggleFold,
    onOpen,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  const { deleting, deleteThread } = useDeleteThread(history, cancelReopen)
  const setDone = useLatestHandler(history.setDone)
  const deleteRow = useLatestHandler(deleteThread)
  const selectedKey =
    frontKeys.launch && history.records.get(frontKeys.launch) ? frontKeys.launch : frontKeys.pane
  const { repos, repoMap, projectGroups, folderWorkspaces, worktreesByRepo } = storeData
  const picker = useMemo(
    () => (
      <ThreadDestinationPicker
        store={{ repos, repoMap, projectGroups, folderWorkspaces, worktreesByRepo }}
        busy={busy}
        isBot={isBotWorkspace}
        launch={launch}
      />
    ),
    [repos, repoMap, projectGroups, folderWorkspaces, worktreesByRepo, busy, isBotWorkspace, launch]
  )
  if (!visible) {
    return null
  }
  return (
    <SidebarSectionSplit
      section="threads"
      projectsCollapsed={standalone || botsFolded}
      hideDivider={standalone}
      projectsFirst={projectsFirst}
      collapsed={folded}
      savedHeight={savedHeight}
    >
      <SidebarSectionHeader
        customizeSection="threads"
        title={t('threads.title', 'Threads')}
        sectionId="threads"
        reorderable={!standalone}
        fold={
          standalone
            ? undefined
            : {
                collapsed: folded,
                label: folded
                  ? t('threads.expand', 'Expand threads')
                  : t('threads.collapse', 'Collapse threads'),
                onToggle: toggleFold
              }
        }
        actions={
          <>
            <NewThreadButton busy={busy} launch={launch} />
            {picker}
            <ThreadDisplayMenu />
          </>
        }
      />
      {!folded && history.ready && (
        <ThreadList
          listRef={listRef}
          closed={history.closed}
          threads={threads}
          doneThreads={doneThreads}
          selectedKey={selectedKey}
          groupBy={groupBy}
          collapsedGroups={groupBy === 'none' ? undefined : collapsedGroups}
          onToggleGroup={toggleGroup}
          renderRow={(thread) => {
            const record = history.records.get(thread.paneKey)
            const home = isHomeThread(thread)
            const editable = Boolean(
              record && history.canEdit(record.key) && deleting !== record.key
            )
            return (
              <ThreadRow
                key={editable && record ? record.key : thread.paneKey}
                thread={thread}
                home={home}
                selected={selectedKey === thread.paneKey}
                done={Boolean(record?.done || record?.archived)}
                editable={editable}
                canToggle={
                  editable && !record?.pendingClose && thread.paneKey !== `launch-${thread.tab.id}`
                }
                deleteDisabled={!!deleting}
                open={open}
                setDone={setDone}
                deleteThread={deleteRow}
                onKeyboardMove={restoreFocusAfterMove}
              />
            )
          }}
        />
      )}
    </SidebarSectionSplit>
  )
}
