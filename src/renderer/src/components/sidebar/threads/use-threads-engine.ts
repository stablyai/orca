import { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { isBotHome } from '../../../../../shared/bots/workspaces/bot-homes'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFolderAncestorsByIdentity } from '../../bots/workspaces/use-worktree-bot'
import { useActivityThreadActionBindings } from '../../activity/thread-list/use-activity-thread-action-bindings'
import { useAllAgentPaneThreads } from '../../activity/threads/use-agent-pane-threads'
import { createThreadOwnerChangeCheck } from './start-thread'
import { placeUntitledChat, sidebarThreads } from './sidebar-threads'
import { useThreadHistory, type SidebarThread } from './thread-history'
import { useDeleteThread } from './use-delete-thread'

const loadReopener = () => import('./reopen-thread')

// An owner move can outlive the sidebar while Settings is open.
const moves = new Map<string, { forget: () => void }>()

const noBulkThreads: SidebarThread[] = []

/** Every thread this window knows, its saved history, and how to open or delete one. */
export function useThreadsEngine({
  onOpen,
  cancelLaunch,
  keepOpenThreads = false
}: {
  onOpen: () => void
  cancelLaunch: () => void
  /** Only closed threads settle on their own. */
  keepOpenThreads?: boolean
}) {
  const t = useTranslate()
  const { allThreads, storeData } = useAllAgentPaneThreads({ inbox: true })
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
  const history = useThreadHistory(live, storeData, isBotWorkspace, allThreads, keepOpenThreads)
  const confirm = useConfirmationDialog()
  const reopen = useRef<AbortController | null>(null)
  const cancelReopen = useCallback(() => reopen.current?.abort(), [])
  const { deleting, deleteThread } = useDeleteThread(history, reopen)
  const { selectThread, markThreadRead } = useActivityThreadActionBindings({
    visibleThreads: noBulkThreads,
    markAllReadThreads: noBulkThreads,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  const open = useMemo(
    () => (thread: SidebarThread) => {
      cancelLaunch()
      onOpen()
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
    [onOpen, selectThread, markThreadRead, t, cancelLaunch, confirm]
  )
  return { storeData, isBotWorkspace, history, deleting, deleteThread, open, cancelReopen }
}
