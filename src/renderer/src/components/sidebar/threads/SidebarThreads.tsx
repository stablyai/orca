import { BOTS_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_GROUP_PREFIX } from '../../../../../shared/folder-workspaces/thread-home'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { findBotByWorkspace } from '../../bots/workspaces/bot-workspace'
import { selectFolderAncestorsByIdentity } from '../../bots/workspaces/use-worktree-bot'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { isBotHome } from '../../../../../shared/bots/workspaces/bot-homes'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import { toast } from 'sonner'
import { ThreadDoneButton, ThreadCard } from './ThreadCard'
import { ThreadDisplayMenu } from './ThreadDisplayMenu'
import { NewThreadButton, ThreadDestinationPicker } from './ThreadDestinationPicker'
import type { ThreadDestination } from './start-thread'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useDeleteThread } from './use-delete-thread'
import { ThreadMenu } from './ThreadMenu'
import { ThreadList } from './ThreadList'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import {
  useAppStoreEntry,
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import { SidebarSectionSplit } from '../SidebarBotsSplit'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { useAllAgentPaneThreads } from '../../activity/threads/use-agent-pane-threads'
import { useThreadHistory, type SidebarThread as AgentPaneThread } from './thread-history'
import { useClosedThreadDisplay } from './use-closed-thread-display'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useActivityThreadActionBindings } from '../../activity/thread-list/use-activity-thread-action-bindings'
import { startThread } from './start-thread'

import {
  openSavedThread,
  placeUntitledChat,
  sidebarThreads,
  type PendingThreadOpen
} from './sidebar-threads'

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
      'pendingSidebarParents',
      'workspaceLineageByChildKey',
      'folderWorkspaces'
    ],
    (state) => selectFolderAncestorsByIdentity(state, statuses)
  )
  const botsByHomeFolder = useMemo(() => Map.groupBy(bots, (bot) => bot.folderWorkspaceId), [bots])
  const groupHomes = useMemo(
    () => new Set<string>(groups.map((group) => folderWorkspaceKey(group.folderWorkspaceId))),
    [groups]
  )
  const isBotWorkspace = useCallback(
    (workspace: Worktree) =>
      Boolean(
        findBotByWorkspace(bots, workspace.id, workspace.hostId) ||
        groupHomes.has(physicalWorkspaceOf(workspace.id)) ||
        (bots.length > 0 &&
          ancestors
            .get(getWorktreeHostIdentity(workspace))
            ?.some((folder) =>
              botsByHomeFolder.get(folder.id)?.some((bot) => isBotHome(folder, bot))
            ))
      ),
    [bots, botsByHomeFolder, groupHomes, ancestors]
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
  const { threads, doneThreads } = history
  const closed = useClosedThreadDisplay(history.closed, storeData, statuses, visible && !folded)
  const reopen = useRef<AbortController | null>(null)
  const reopening = useRef<PendingThreadOpen | null>(null)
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
    () => (thread: AgentPaneThread, onOpened?: () => void) => {
      const saved = thread.saved
      const current = reopening.current
      if (saved && current?.key === saved.key && current.canJoin?.()) {
        current.onOpened = onOpened ?? current.onOpened
        return
      }
      cancelLaunch()
      onOpen()
      reopen.current?.abort()
      if (saved?.pendingClose) {
        toast.error(
          t('threads.stopUnconfirmed', 'Could not confirm the agent stopped. Retry Delete thread.')
        )
        return
      }
      if (saved) {
        const controller = new AbortController()
        reopen.current = controller
        const request = { key: saved.key, onOpened }
        reopening.current = request
        void openSavedThread(saved, controller.signal, confirm, request).finally(() => {
          if (reopen.current === controller) {
            reopening.current = null
          }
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
    [onOpen, selectThread, markThreadRead, t, cancelLaunch, confirm]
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
          closed={closed}
          threads={threads}
          doneThreads={doneThreads}
          selectedKey={selectedKey}
          renderRow={(thread) => {
            const record = history.records.get(thread.paneKey)
            const groupId = projectGroupIdFromRepoId(thread.worktree.repoId)
            const home = groupId?.startsWith(THREAD_HOME_GROUP_PREFIX)
            const completed = Boolean(record?.done || record?.archived)
            const filtered = closed.isClosed(thread)
            const reopenTab =
              filtered && !!(record?.chat || (record?.provider && isAiVaultAgent(record.agent)))
            const done = completed || filtered
            const action = done
              ? t('threads.reopen', 'Reopen thread')
              : t('threads.moveToDone', 'Move to Done')
            const editable = record && history.canEdit(record.key) && deleting !== record.key
            const canToggle =
              editable &&
              !record.pendingClose &&
              thread.paneKey !== `launch-${thread.tab.id}` &&
              (!filtered || completed || reopenTab)
            const toggleCompletion = () => {
              const save =
                reopenTab && record
                  ? history.clearDoneAfterOpen(record)
                  : history.setDone(thread.paneKey, !completed)
              void save.catch(() => {
                toast.error(t('threads.doneError', 'Could not save the thread status.'))
              })
            }
            const toggleDone = reopenTab
              ? () => open(thread, completed ? toggleCompletion : undefined)
              : toggleCompletion
            const card = (
              <ThreadCard
                key={thread.paneKey}
                thread={thread}
                home={home}
                selected={selectedKey === thread.paneKey}
                open={open}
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
                        toggleDone()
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
                onDelete={() => void deleteThread(thread)}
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
