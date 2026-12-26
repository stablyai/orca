import { BOTS_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_GROUP_PREFIX } from '../../../../../shared/folder-workspaces/thread-home'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import { toast } from 'sonner'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { ThreadRow } from './ThreadRow'
import { ThreadDisplayMenu } from './ThreadDisplayMenu'
import { NewThreadButton, ThreadDestinationPicker } from './ThreadDestinationPicker'
import type { ThreadDestination } from './start-thread'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { ThreadList } from './ThreadList'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SidebarSectionSplit } from '../SidebarBotsSplit'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { startThread } from './start-thread'

import { useFrontThreadKey } from './use-front-thread-key'
import { useThreadsEngine } from './use-threads-engine'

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
  const profile = useAppStoreKey('activeOrcaProfileId')
  const listRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const cancelLaunch = useCallback(() => {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
  }, [])
  const { storeData, isBotWorkspace, history, deleting, deleteThread, open, cancelReopen } =
    useThreadsEngine({ onOpen, cancelLaunch })
  const { threads, doneThreads } = history
  const setDone = useLatestHandler(history.setDone)
  const deleteRow = useLatestHandler(deleteThread)
  const focusAfterMove = useRef<HTMLButtonElement | null>(null)
  const restoreFocusAfterMove = useCallback((button: HTMLButtonElement) => {
    focusAfterMove.current = button
  }, [])
  useEffect(() => {
    const previous = focusAfterMove.current
    focusAfterMove.current = null
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      const target =
        listRef.current?.querySelector<HTMLButtonElement>(
          '[data-thread-target][aria-expanded]:enabled'
        ) ?? listRef.current?.querySelector<HTMLButtonElement>('[data-thread-target]')
      target?.focus()
    }
  }, [threads, doneThreads])
  const selectedKey = useFrontThreadKey(visible && !folded, (tabId) => {
    const key = `launch-${tabId}`
    return history.records.get(key) ? key : undefined
  })
  const toggle = useCallback(() => appStoreActions.toggleCollapsedGroup(FOLD_KEY), [])
  const launch = useCallback(
    async (destination: ThreadDestination) => {
      if (pending.current) {
        return
      }
      cancelReopen()
      const controller = new AbortController()
      pending.current = controller
      setBusy(true)
      if (folded) {
        toggle()
      }
      onOpen()
      cancelPendingBotThreadOpen()
      const intent = watchChatOpenIntent()
      await startThread(destination, () => controller.signal.aborted || intent.moved())
        .catch((error) => {
          if (!controller.signal.aborted && !intent.moved()) {
            toast.error(
              error instanceof Error ? error.message : t('threads.error', 'Could not start thread')
            )
          }
        })
        .finally(() => {
          intent.stop()
          if (pending.current === controller) {
            pending.current = null
            setBusy(false)
          }
        })
    },
    [folded, toggle, onOpen, t, cancelReopen]
  )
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
  useEffect(
    () => () => {
      cancelLaunch()
      cancelReopen()
    },
    [visible, profile, cancelLaunch, cancelReopen]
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
                onToggle: toggle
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
          renderRow={(thread) => {
            const record = history.records.get(thread.paneKey)
            const groupId = projectGroupIdFromRepoId(thread.worktree.repoId)
            const home = groupId?.startsWith(THREAD_HOME_GROUP_PREFIX)
            const editable = Boolean(
              record && history.canEdit(record.key) && deleting !== record.key
            )
            return (
              <ThreadRow
                key={editable && record ? record.key : thread.paneKey}
                thread={thread}
                home={Boolean(home)}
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
