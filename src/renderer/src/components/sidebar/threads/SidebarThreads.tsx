import { BOTS_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_GROUP_PREFIX } from '../../../../../shared/folder-workspaces/thread-home'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import { toast } from 'sonner'
import { ThreadDoneButton, ThreadCard } from './ThreadCard'
import { ThreadDisplayMenu } from './ThreadDisplayMenu'
import { NewThreadButton, ThreadDestinationPicker } from './ThreadDestinationPicker'
import type { ThreadDestination } from './start-thread'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { appStoreActions } from '@/store/actions'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useDeleteThread } from './use-delete-thread'
import { ThreadMenu } from './ThreadMenu'
import { ThreadFilterBar, useThreadFilter } from './ThreadFilterBar'
import { ThreadList } from './ThreadList'
import { useThreadBots } from './use-thread-bots'
import { threadBranch } from './thread-tree'
import { toggleBranch, useThreadBranches } from './use-thread-branches'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreEntry, useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { SidebarSectionSplit } from '../SidebarBotsSplit'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { useAllAgentPaneThreads } from '../../activity/threads/use-agent-pane-threads'
import { useThreadHistory, type SidebarThread as AgentPaneThread } from './thread-history'
import { useActivityThreadActionBindings } from '../../activity/thread-list/use-activity-thread-action-bindings'
import { createThreadOwnerChangeCheck, startThread } from './start-thread'

import { placeUntitledChat, sidebarThreads } from './sidebar-threads'

const loadReopener = () => import('./reopen-thread')

// An owner move can outlive the sidebar while Settings is open.
const moves = new Map<string, { forget: () => void }>()

const noBulkThreads: AgentPaneThread[] = []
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
  const { allThreads, storeData } = useAllAgentPaneThreads({ inbox: true })
  const listRef = useRef<HTMLDivElement>(null)
  const front = useAppStoreFieldsWhen(
    visible && !folded,
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    selectFrontTab,
    null
  )
  const terminalId = front?.contentType === 'terminal' ? front.entityId : null
  const leaf = useAppStoreEntry(
    'terminalLayoutsByTabId',
    terminalId,
    (layout) => layout?.activeLeafId
  )
  const { isBotWorkspace, isBotRoom } = useThreadBots()
  const names = useStructuredChatTabNames()
  const live = useMemo(
    () =>
      sidebarThreads(
        { allThreads, storeData },
        names,
        t('threads.untitled', 'New thread'),
        isBotWorkspace,
        isBotRoom
      ),
    [allThreads, storeData, names, t, isBotWorkspace, isBotRoom]
  )
  const history = useThreadHistory(live, storeData)
  const { threads, doneThreads, parents, isCollapsed } = useThreadBranches(history, visible)
  const { matches, keepOpened, ...filterBar } = useThreadFilter(
    useMemo(() => [...threads, ...doneThreads], [threads, doneThreads]),
    history.records
  )
  const reopen = useRef<AbortController | null>(null)
  const confirm = useConfirmationDialog()
  const { deleting, deleteThread } = useDeleteThread(history, reopen)
  const focusAfterMove = useRef<HTMLButtonElement | null>(null)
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
  const launchKey = terminalId && `launch-${terminalId}`
  const selectedKey =
    front?.contentType === 'agent-session'
      ? chatPaneKey(front.entityId)
      : launchKey && history.records.get(launchKey)
        ? launchKey
        : terminalId && leaf && isTerminalLeafId(leaf)
          ? makePaneKey(terminalId, leaf)
          : undefined
  const { selectThread, markThreadRead } = useActivityThreadActionBindings({
    visibleThreads: noBulkThreads,
    markAllReadThreads: noBulkThreads,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const cancelLaunch = useCallback(() => {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
  }, [])
  const toggle = useCallback(() => appStoreActions.toggleCollapsedGroup(FOLD_KEY), [])
  const launch = useCallback(
    async (destination: ThreadDestination) => {
      if (pending.current) {
        return
      }
      reopen.current?.abort()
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
    [folded, toggle, onOpen, t]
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
      reopen.current?.abort()
    },
    [visible, profile, cancelLaunch]
  )
  const open = useMemo(
    () => (thread: AgentPaneThread) => {
      cancelLaunch()
      onOpen()
      keepOpened(thread.paneKey)
      reopen.current?.abort()
      const saved = thread.saved
      if (saved?.pendingClose) {
        toast.error(
          t('threads.stopUnconfirmed', 'Could not confirm the agent stopped. Retry Delete thread.')
        )
        return
      }
      if (saved) {
        cancelPendingBotThreadOpen()
        const intent = watchChatOpenIntent()
        const controller = new AbortController()
        reopen.current = controller
        const initial = useAppStore.getState()
        const selection = captureWorkspaceSelection(initial)
        const tab = selectFrontTab(initial)?.id
        const stale = createThreadOwnerChangeCheck(saved.host)
        const cancelled = () => controller.signal.aborted || stale()
        void loadReopener()
          .then(({ reopenThread }) =>
            cancelled() || intent.moved() || selectFrontTab(useAppStore.getState())?.id !== tab
              ? undefined
              : reopenThread(saved, cancelled, controller.signal, confirm)
          )
          .finally(intent.stop)
          .catch((error) => {
            if (cancelled() || !isWorkspaceSelected(useAppStore.getState(), selection)) {
              return
            }
            toast.error(
              error instanceof Error
                ? error.message
                : t('threads.reopenError', 'Could not reopen thread')
            )
          })
        return
      }
      const host = selectThread(thread)
      if (thread.untitledChat && host) {
        placeUntitledChat(thread, host, moves)
      }
      if (thread.unread) {
        markThreadRead(thread)
      }
    },
    [onOpen, keepOpened, selectThread, markThreadRead, t, cancelLaunch, confirm]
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
      {!folded && threads.length + doneThreads.length > 0 && <ThreadFilterBar {...filterBar} />}
      {!folded && history.ready && (
        <ThreadList
          listRef={listRef}
          parents={parents}
          isCollapsed={isCollapsed}
          matches={matches}
          threads={threads}
          doneThreads={doneThreads}
          selectedKey={selectedKey}
          renderRow={({ thread, ...branch }) => {
            const record = history.records.get(thread.paneKey)
            const groupId = projectGroupIdFromRepoId(thread.worktree.repoId)
            const home = groupId?.startsWith(THREAD_HOME_GROUP_PREFIX)
            const done = Boolean(record?.done || record?.archived)
            const action = done
              ? t('threads.reopen', 'Reopen thread')
              : t('threads.moveToDone', 'Move to Done')
            const editable = record && history.canEdit(record.key) && deleting !== record.key
            const canToggle =
              editable && !record.pendingClose && thread.paneKey !== `launch-${thread.tab.id}`
            const toggleDone = async () => {
              try {
                const branch = done ? [thread] : threadBranch(threads, parents, thread)
                await Promise.all(
                  branch.map((moved) => {
                    // Only what happens from here on shows as unread in Done.
                    if (!done && moved.unread && !moved.saved) {
                      markThreadRead(moved)
                    }
                    return history.setDone(moved.paneKey, !done)
                  })
                )
              } catch {
                toast.error(t('threads.doneError', 'Could not save the thread status.'))
              }
            }
            const card = (
              <ThreadCard
                key={thread.paneKey}
                thread={thread}
                home={home}
                selected={selectedKey === thread.paneKey}
                open={open}
                toggle={toggleBranch}
                {...branch}
                action={
                  canToggle ? (
                    <ThreadDoneButton
                      done={done}
                      label={action}
                      title={thread.paneTitle.trim()}
                      onClick={(event) => {
                        if (event.detail === 0 && document.activeElement === event.currentTarget) {
                          focusAfterMove.current = event.currentTarget
                        }
                        void toggleDone()
                      }}
                    />
                  ) : null
                }
              />
            )
            return editable ? (
              <ThreadMenu
                key={record.key}
                done={done}
                action={action}
                onToggle={canToggle ? toggleDone : undefined}
                disabled={!!deleting}
                onDelete={thread.origin ? undefined : () => void deleteThread(thread)}
              >
                {card}
              </ThreadMenu>
            ) : (
              card
            )
          }}
        />
      )}
    </SidebarSectionSplit>
  )
}
