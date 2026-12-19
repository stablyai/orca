import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { findBotByWorkspace } from '../../bots/bot-workspace'
import { botOfFolders, selectFolderAncestorsByIdentity } from '../../bots/use-worktree-bot'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import { LoaderCircle, SquarePen } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ThreadDoneButton, DoneHeader, ThreadCard } from './ThreadCard'
import { ThreadDisplayMenu } from './ThreadDisplayMenu'
import { ThreadDestinationPicker } from './ThreadDestinationPicker'
import type { ThreadDestination } from './start-thread'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { appStoreActions } from '@/store/actions'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { SidebarSectionSplit } from '../SidebarBotsSplit'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { useFocusedAgentPaneKey } from '../workspace-card/activity/focused-agent-row-highlight'
import { useAllAgentPaneThreads } from '../../activity/threads/use-agent-pane-threads'
import { useThreadHistory, type SidebarThread as AgentPaneThread } from './thread-history'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useActivityThreadActionBindings } from '../../activity/thread-list/use-activity-thread-action-bindings'
import { createThreadOwnerChangeCheck, startThread } from './start-thread'

import { sidebarThreads } from './sidebar-threads'

const loadReopener = () => import('./reopen-thread')

const threadKey = (thread: AgentPaneThread | 'done') =>
  thread === 'done' ? 'done' : thread.paneKey
const FOLD_KEY = 'threads-section'

export default function SidebarThreads({
  onOpen,
  visible,
  projectsFirst
}: {
  onOpen: () => void
  visible: boolean
  projectsFirst: boolean
}) {
  const t = useTranslate()
  const savedHeight = useAppStoreKey('sidebarThreadsHeight')
  const folded = useAppStoreKey('collapsedGroups', (groups) => groups.has(FOLD_KEY))
  const profile = useAppStoreKey('activeOrcaProfileId')
  const workspace = useAppStoreKey('activeWorktreeId')
  const focused = useFocusedAgentPaneKey(workspace ?? '')
  const terminal = useAppStoreKey('activeView', (view) => view === 'terminal')
  const { allThreads, storeData } = useAllAgentPaneThreads({ inbox: true })
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const activeTabId = useAppStoreFields(
    ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    (s) => (workspace ? selectActiveTabForWorktree(s, workspace)?.id : null)
  )
  const bots = useBots()
  const groups = useBotGroups()
  const statuses = useRuntimeStatusByEnvironmentId()
  const ancestors = useAppStoreFields(
    [
      'worktreesByRepo',
      'worktreeLineageById',
      'crossStoreLineageByStoreKey',
      'ownLineageInstallationId',
      'removedRuntimeEnvironmentIds',
      'workspaceLineageByChildKey',
      'folderWorkspaces'
    ],
    (state) => selectFolderAncestorsByIdentity(state, statuses)
  )
  const isBotWorkspace = useCallback(
    (workspace: Worktree) =>
      Boolean(
        findBotByWorkspace(bots, workspace.id, workspace.hostId) ||
        botOfHomeWorkspace(groups, physicalWorkspaceOf(workspace.id)) ||
        botOfFolders(ancestors.get(getWorktreeHostIdentity(workspace)) ?? [], bots)
      ),
    [bots, groups, ancestors]
  )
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
  const history = useThreadHistory(live, storeData, isBotWorkspace, allThreads)
  const [expanded, setExpanded] = useState(false)
  const { threads, doneThreads } = history
  const rows = useMemo(
    () =>
      doneThreads.length
        ? [...threads, 'done' as const, ...(expanded ? doneThreads : [])]
        : threads,
    [threads, doneThreads, expanded]
  )
  const focusAfterMove = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const previous = focusAfterMove.current
    focusAfterMove.current = null
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      const target =
        scrollElement?.querySelector<HTMLButtonElement>('[data-thread-target][aria-expanded]') ??
        scrollElement?.querySelector<HTMLButtonElement>('[data-thread-target]')
      target?.focus()
    }
  }, [rows, scrollElement])
  const selectedKey = terminal
    ? (focused ??
      live.find(
        (thread) =>
          thread.tab.id === activeTabId &&
          workspace === thread.worktree.id &&
          !thread.latestEvent &&
          !thread.currentAgentState
      )?.paneKey)
    : undefined
  const { selectThread, markThreadRead } = useActivityThreadActionBindings({
    visibleThreads: threads,
    markAllReadThreads: threads,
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
  const toggle = () => appStoreActions.toggleCollapsedGroup(FOLD_KEY)
  const request = useRef(0)
  const launch = async (destination: ThreadDestination) => {
    if (pending.current) {
      return
    }
    request.current++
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
  }
  useEffect(
    () => () => {
      cancelLaunch()
      request.current++
    },
    [visible, profile, cancelLaunch]
  )
  const open = useMemo(
    () => (thread: AgentPaneThread) => {
      cancelLaunch()
      onOpen()
      const token = ++request.current
      const saved = thread.saved
      if (saved) {
        cancelPendingBotThreadOpen()
        const intent = watchChatOpenIntent()
        const selection = captureWorkspaceSelection(useAppStore.getState())
        const stale = createThreadOwnerChangeCheck(saved.host)
        const cancelled = () => token !== request.current || stale()
        void loadReopener()
          .then(({ reopenThread }) =>
            cancelled() || intent.moved() ? undefined : reopenThread(saved, cancelled)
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
      selectThread(thread)
      if (thread.unread) {
        markThreadRead(thread)
      }
    },
    [onOpen, selectThread, markThreadRead, t, cancelLaunch]
  )
  if (!visible) {
    return null
  }
  const label = t('threads.new', 'New thread')
  return (
    <SidebarSectionSplit
      section="threads"
      projectsFirst={projectsFirst}
      collapsed={folded}
      savedHeight={savedHeight}
      setHeight={appStoreActions.setSidebarThreadsHeight}
    >
      <SidebarSectionHeader
        title={t('threads.title', 'Threads')}
        sectionId="threads"
        reorderable
        fold={{
          collapsed: folded,
          label: folded
            ? t('threads.expand', 'Expand threads')
            : t('threads.collapse', 'Collapse threads'),
          onToggle: toggle
        }}
        actions={
          <>
            <ThreadDisplayMenu />
            <Button
              variant="ghost-muted"
              size="icon-xs"
              disabled={busy}
              title={label}
              aria-label={label}
              onClick={() => void launch(null)}
            >
              {busy ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <SquarePen className="size-3.5" />
              )}
            </Button>
            <ThreadDestinationPicker
              store={storeData}
              busy={busy}
              isBot={isBotWorkspace}
              launch={launch}
            />
          </>
        }
      />
      {!folded && history.ready && rows.length > 0 && (
        <div
          ref={setScrollElement}
          className="worktree-sidebar-scrollbar min-h-0 overflow-y-auto pl-1"
        >
          <VirtualizedList
            rows={rows}
            getRowKey={threadKey}
            activeRowKey={selectedKey}
            revealActiveRowOnKeyChangeOnly
            scrollElement={scrollElement}
            estimateRowHeightPx={32}
            renderRow={(thread) => {
              if (thread === 'done') {
                return (
                  <DoneHeader
                    expanded={expanded}
                    count={doneThreads.length}
                    onToggle={() => setExpanded((value) => !value)}
                  />
                )
              }
              const record = history.records.get(thread.paneKey)
              const groupId = projectGroupIdFromRepoId(thread.worktree.repoId)
              const home = Boolean(
                groupId &&
                thread.worktree.displayName === 'Home' &&
                !storeData.projectGroups.some(
                  (group) =>
                    group.id === groupId && getRepoExecutionHostId(group) === thread.worktree.hostId
                )
              )
              const done = Boolean(record?.done || record?.archived)
              const action = done
                ? t('threads.reopen', 'Reopen thread')
                : t('threads.markDone', 'Mark as done')
              return (
                <ThreadCard
                  thread={thread}
                  home={home}
                  selected={selectedKey === thread.paneKey}
                  open={open}
                  action={
                    record && history.canSetDone(record.key) ? (
                      <ThreadDoneButton
                        done={done}
                        label={[action, thread.paneTitle].join(' ')}
                        onClick={async (event) => {
                          if (
                            event.detail === 0 &&
                            document.activeElement === event.currentTarget
                          ) {
                            focusAfterMove.current = event.currentTarget
                          }
                          try {
                            await history.setDone(thread.paneKey, !done)
                          } catch {
                            toast.error(t('threads.doneError', 'Could not save the thread status.'))
                          }
                        }}
                      />
                    ) : null
                  }
                />
              )
            }}
          />
        </div>
      )}
    </SidebarSectionSplit>
  )
}
