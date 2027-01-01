import { useEffect, useLayoutEffect, useMemo } from 'react'
import { toast } from 'sonner'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { terminalTreeHasLeaf } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { translate } from '@/i18n/i18n'
import {
  observeActiveChatOpen,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { AppState } from '@/store/types'
import { snoozeBaseline } from '../snooze/thread-snooze'
import { createNotificationWakes } from '../snooze/notification-wakes'
import { hasNewMessage, type SnoozeFields } from '../snooze/snooze-history'
import type { SavedThread, SidebarThread } from '../thread-record'
import type { useThreadsEngine } from '../use-threads-engine'
import { prepareArchiveClose } from './close-archived-pane'
import { readTerminalBell } from './read-terminal-bell'
import { placeholderTabId } from './thread-archive-rule'
import { shownThreadTitle } from './thread-list-title'
import {
  openThreadIndex,
  useUnifiedThreads,
  type UnifiedThreadActions
} from './unified-threads-store'
import type { workerAttention } from './worker-attention'

type Owner = Pick<
  ReturnType<typeof useThreadsEngine>,
  'history' | 'open' | 'deleteThread' | 'present'
> & {
  profile: AppState['activeOrcaProfileId']
  isRunning: (paneKey: string) => boolean
  waiting: ReturnType<typeof workerAttention>['waiting'] | undefined
  workerParent: NonNullable<UnifiedThreadActions['workerParent']>
}

type PendingArchive = {
  restore: boolean
  closing?: () => boolean
  intent?: ReturnType<typeof watchReopen>
}

function frontLayout(state: AppState, tab: ReturnType<typeof selectFrontTab>) {
  return tab?.contentType === 'terminal' ? state.terminalLayoutsByTabId[tab.entityId] : undefined
}

function watchReopen(closing?: SavedThread) {
  const intent = watchChatOpenIntent()
  const pane = closing && !closing.chat ? parsePaneKey(closing.pane) : null
  const retiring = closing?.chat ?? pane?.tabId
  const initial = useAppStore.getState()
  let front = selectFrontTab(initial)
  let leaf = frontLayout(initial, front)?.activeLeafId
  let moved = false
  const unobserve = observeActiveChatOpen((state) => {
    const next = selectFrontTab(state)
    const layout = frontLayout(state, next)
    const previousLeaf = leaf
    leaf = layout?.activeLeafId
    if (next?.id === front?.id) {
      if (previousLeaf !== leaf) {
        // Selecting the requested pane is deferred. Its removal also selects a sibling.
        const expected =
          pane &&
          next?.entityId === pane.tabId &&
          (leaf === pane.leafId ||
            (previousLeaf === pane.leafId && !terminalTreeHasLeaf(layout?.root, pane.leafId)))
        moved ||= !expected
      }
      return
    }
    // Closing the selected tab can itself select the next tab.
    const previous = front
    if (
      !previous ||
      !retiring ||
      previous.entityId !== retiring ||
      state.unifiedTabsByWorktree[previous.worktreeId]?.some((tab) => tab.id === previous.id)
    ) {
      moved = true
    }
    front = next
  })
  return {
    moved: () => moved || intent.moved(),
    stop() {
      unobserve()
      intent.stop()
    }
  }
}

export function useThreadCommands(owner: Owner) {
  const { profile } = owner
  const commands = useMemo(() => threadCommands(profile), [profile])
  useLayoutEffect(() => commands.attach(owner), [commands, owner])
  // Apply notifications after history writes from the same render, including provider-key changes.
  useEffect(() => commands.flush(), [commands, owner])
  return commands.actions
}

/** A snoozed row shows no unread, so its workspace and the Dock must not either. */
function readSnoozed({ paneKey, unread, worktree, tab }: SidebarThread) {
  const { terminalLayoutsByTabId, unreadTerminalTabs } = useAppStore.getState()
  // The tab's bell in a split may be another pane's.
  const rang =
    !!unreadTerminalTabs[tab.id] && terminalLayoutsByTabId[tab.id]?.root?.type !== 'split'
  if (unread) {
    appStoreActions.acknowledgeAgents([paneKey], undefined, 'explicit')
  }
  if (unread || rang) {
    appStoreActions.readOnScreenAttention(
      {
        workspaceIds: [worktree.id],
        targets: rang ? [{ worktreeId: worktree.id, tabId: tab.id }] : []
      },
      { screenArrived: false, markersRead: true }
    )
  }
}

function threadCommands(profile: Owner['profile']) {
  const t = translate
  let latest: Owner | null = null
  function attach(owner: Owner) {
    latest = owner
    return () => {
      latest = null
    }
  }
  const current = () =>
    latest?.history.ready && useAppStore.getState().activeOrcaProfileId === profile ? latest : null
  const notifications = createNotificationWakes(() => current()?.history)
  const pending = new Map<string, PendingArchive>()
  const failed = () => {
    toast.error(t('threads.doneError', 'Could not save the thread status.'))
    return undefined
  }
  async function save(owner: Owner, paneKey: string, done: boolean) {
    try {
      return (await owner.history.setDone(paneKey, done)) ?? failed()
    } catch {
      return failed()
    }
  }
  async function changeSnooze(paneKey: string, fields: SnoozeFields): Promise<boolean> {
    const saved = await current()
      ?.history.setSnooze(paneKey, fields)
      .catch(() => undefined)
    if (!saved) {
      failed()
      return false
    }
    const history = current()?.history
    const live = history?.records.get(paneKey) ?? history?.savedRecord(saved.key)
    return !notifications.waking(paneKey, saved) && (!live || !hasNewMessage(live, saved))
  }
  async function undo(choice: SavedThread, before: SavedThread, reopen?: SidebarThread) {
    const owner = current()
    if (!owner?.history.currentChoice(choice, before)) {
      return
    }
    const intent = reopen && watchReopen()
    try {
      const restored = await owner.history.undoDone(choice, before, Date.now())
      const live = current()
      if (
        restored &&
        reopen &&
        intent &&
        !intent.moved() &&
        live &&
        !live.history.reopened(choice)
      ) {
        live.open({ ...reopen, paneKey: `history:${restored.key}`, saved: restored })
      }
    } catch {
      failed()
    } finally {
      intent?.stop()
    }
  }
  function restore(paneKey: string) {
    const owner = current()
    const row = owner?.history.records.get(paneKey)
    if (!owner || !row || row.pendingClose) {
      return undefined
    }
    // Done is visible before its write commits. An immediate restore cancels its close.
    const request = pending.get(row.key)
    if (request) {
      request.restore = true
      request.intent?.stop()
      request.intent = undefined
      return request
    }
    void save(owner, paneKey, false)
    return undefined
  }
  async function archive(paneKey: string, options?: { undoToast?: boolean }) {
    const owner = current()
    if (!owner) {
      return
    }
    if (owner.isRunning(paneKey)) {
      toast.error(
        t('threads.archiveRunning', 'This thread is running. Stop it or answer it first.')
      )
      return
    }
    const { threads, terminals, doneThreads, records } = owner.history
    const record = records.get(paneKey)
    if (!record || record.pendingClose) {
      failed()
      return
    }
    if (record.done || pending.has(record.key)) {
      return
    }
    const matches = (row: SidebarThread) => row.paneKey === paneKey
    const thread = threads.find(matches) ?? terminals.find(matches) ?? doneThreads.find(matches)
    const close =
      thread && !record.tabOnly && !placeholderTabId(record.pane)
        ? prepareArchiveClose(thread, record)
        : undefined
    // A done row shows no unread. Read now, not after the save, which could clear a later bell.
    if (thread?.plainTerminal && thread.unread) {
      readTerminalBell(thread)
    }
    const request: PendingArchive = { restore: false }
    pending.set(record.key, request)
    try {
      const choice = await save(owner, paneKey, true)
      if (!choice) {
        return
      }
      const active = () => current()?.history.currentChoice(choice, record)
      const idle = () => {
        const live = current()
        const row = live?.history.records.get(paneKey)
        return (
          !request.restore &&
          !!live &&
          row?.key === choice.key &&
          row.at === choice.at &&
          row.turn === choice.turn &&
          !live.isRunning(paneKey) &&
          !!live.history.currentChoice(choice, record)
        )
      }
      let closed = false
      if (close && idle() && close.current()) {
        appStoreActions.acknowledgeAgents([paneKey], undefined, 'explicit')
        const result = await close.run(idle, () => {
          request.closing = close.current
        })
        if (result === 'failed' && active()) {
          toast.error(t('threads.closeError', 'Could not close the thread.'))
          await undo(choice, record)
          return
        }
        closed = result === 'closed'
      }
      if (request.restore) {
        const reopen = closed && request.intent && !request.intent.moved()
        await undo(choice, record, reopen ? thread : undefined)
        return
      }
      if (options?.undoToast && active()) {
        toast(t('threads.markedDoneToast', 'Marked as done'), {
          description: thread ? shownThreadTitle(thread, t) : record.title.trim() || undefined,
          action: {
            label: t('common.undo', 'Undo'),
            onClick: () => {
              // Settings may have unmounted the host that showed this toast.
              if (useAppStore.getState().activeOrcaProfileId === profile) {
                useUnifiedThreads
                  .getState()
                  .actions?.undo?.(choice, record, closed ? thread : undefined)
              }
            }
          }
        })
      }
    } finally {
      request.intent?.stop()
      pending.delete(record.key)
    }
  }
  const actions: UnifiedThreadActions = {
    open(thread) {
      const owner = current()
      const row = owner?.history.records.get(thread.paneKey)
      const request = row?.done ? restore(thread.paneKey) : undefined
      owner?.open(thread)
      if (!thread.saved && request?.closing?.()) {
        request.intent = watchReopen(row)
      }
    },
    remove: (thread) => void current()?.deleteThread(thread),
    restore: (paneKey) => void restore(paneKey),
    async snooze(thread, until) {
      const owner = current()
      if (!owner) {
        return false
      }
      const { paneKey } = thread
      const live = owner.present(openThreadIndex(owner.history.threads).get(paneKey) ?? thread)
      const asleep = await changeSnooze(paneKey, {
        snoozedUntil: until,
        ...snoozeBaseline({ ...live, waitingWorkerRequests: owner.waiting?.get(paneKey)?.requests })
      })
      if (asleep) {
        readSnoozed(live)
      }
      return asleep
    },
    wake: (paneKey) => void changeSnooze(paneKey, {}),
    workerParent: (pane, dispatch, workspace) => current()?.workerParent(pane, dispatch, workspace),
    suppressNotification: notifications.suppress,
    archive: (paneKey, options) => void archive(paneKey, options),
    undo: (choice, before, reopen) => void undo(choice, before, reopen)
  }
  return { actions, attach, flush: notifications.flush }
}
