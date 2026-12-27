import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActivityThreadActionBindings } from '../../activity/thread-list/use-activity-thread-action-bindings'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import type { PendingThreadOpen } from './reopen-thread'
import { placeUntitledChat } from './sidebar-threads'
import { createThreadOwnerChangeCheck, startThread, type ThreadDestination } from './start-thread'
import type { SidebarThread } from './thread-history'

const loadReopener = () => import('./reopen-thread')

// An owner move can outlive the sidebar while Settings is open.
const moves = new Map<string, { forget: () => void }>()

const noBulkThreads: SidebarThread[] = []

/** Starts new threads and opens listed ones, one at a time. */
export function useThreadOpening({
  visible,
  folded,
  toggleFold,
  onOpen,
  acknowledgeAgents,
  unacknowledgeAgents
}: {
  visible: boolean
  folded: boolean
  toggleFold: () => void
  onOpen: () => void
} & Pick<ActivityThreadSnapshot['storeData'], 'acknowledgeAgents' | 'unacknowledgeAgents'>) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const profile = useAppStoreKey('activeOrcaProfileId')
  const { selectThread, markThreadRead } = useActivityThreadActionBindings({
    visibleThreads: noBulkThreads,
    markAllReadThreads: noBulkThreads,
    acknowledgeAgents,
    unacknowledgeAgents
  })
  const reopen = useRef<AbortController | null>(null)
  const reopening = useRef<PendingThreadOpen | null>(null)
  const cancelReopen = useCallback(() => reopen.current?.abort(), [])
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const cancelLaunch = useCallback(() => {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
  }, [])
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
        toggleFold()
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
    [folded, toggleFold, onOpen, t, cancelReopen]
  )
  const open = useCallback(
    (thread: SidebarThread, onOpened?: () => void) => {
      const saved = thread.saved
      const current = reopening.current
      if (saved && current?.key === saved.key && current.canJoin()) {
        current.onOpened = onOpened ?? current.onOpened
        return
      }
      cancelLaunch()
      onOpen()
      cancelReopen()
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
        const request: PendingThreadOpen = {
          key: saved.key,
          onOpened,
          canJoin: () =>
            !cancelled() && !intent.moved() && selectFrontTab(useAppStore.getState())?.id === tab
        }
        reopening.current = request
        void loadReopener()
          .then(({ reopenThread }) =>
            request.canJoin()
              ? reopenThread(saved, cancelled, controller.signal, confirm, request)
              : undefined
          )
          .finally(() => {
            intent.stop()
            if (reopening.current === request) {
              reopening.current = null
            }
          })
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
    [onOpen, selectThread, markThreadRead, t, cancelLaunch, cancelReopen, confirm]
  )
  useEffect(
    () => () => {
      cancelLaunch()
      cancelReopen()
    },
    [visible, profile, cancelLaunch, cancelReopen]
  )
  return { busy, launch, open, cancelReopen }
}
