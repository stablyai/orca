import { ArrowUpRight, Copy, Eye, EyeOff, Folder, Trash2, X } from 'lucide-react-native'
import { useCallback, useMemo, useState } from 'react'
import { Alert } from 'react-native'
import { ActionSheetModal, type ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { useTransientToast } from '../components/feedback/TransientToast'
import { isOpeningUnasked } from '../navigation/open-beside'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileHomeData } from '../home/use-mobile-home-data'
import { threadMenuActions } from './threads/thread-row-actions'
import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import { rowThreadSubject } from './threads/thread-subject'
import { useReopenThread } from './threads/use-reopen-thread'
import { useThreadActions } from './threads/use-thread-actions'
import type { AgentActivityChange, AgentListRow } from './agent-list-rows'
import type { AgentListRowHandlers } from './MobileAgentListRows'
import { failToast } from '../components/feedback/fail-toast'

/**
 * Tap opens the agent's tab and marks it read; long-press offers it, its workspace, its title and
 * the desktop's read and clear. Shared by Feed and Agents.
 */
export function useAgentListRowActions(
  {
    sortedHosts: hosts,
    allClients: clients,
    applyAgentActivity: applyActivity,
    changeThread
  }: Pick<MobileHomeData, 'applyAgentActivity' | 'changeThread'> & {
    sortedHosts: readonly { id: string; name: string }[]
    allClients: readonly { hostId: string; client: RpcClient }[]
  },
  /** Threads is in front, so a thread that takes a while to reopen may still open over it. */
  focused: boolean,
  options?: { openSession?: (row: AgentListRow, withPane: boolean) => void }
) {
  const t = useMobileTranslation()
  const openMobileSession = useOpenMobileSession()
  const clipboard = useClipboardWriter()
  const { message, action, showToast, showActionToast } = useTransientToast()
  const threads = useThreadActions(clients, changeThread, showActionToast)
  const [held, setHeld] = useState<{ row: AgentListRow; asThread: boolean } | null>(null)

  const customOpenSession = options?.openSession
  const open = useCallback(
    (row: AgentListRow, withPane: boolean) =>
      customOpenSession
        ? customOpenSession(row, withPane)
        : openMobileSession({
            hostId: row.hostId,
            worktreeId: row.entry.worktreeId,
            name: row.entry.workspaceName,
            ...(row.entry.executionHost ? { executionHost: row.entry.executionHost.id } : {}),
            // Home's lists span desktops, so Back returns to them rather than to this desktop's list.
            standalone: true,
            ...(withPane ? { paneKey: row.entry.agent.paneKey } : {})
          }),
    [customOpenSession, openMobileSession]
  )
  const { takeOutOfDone } = threads
  const opened = useCallback(
    (row: AgentListRow) => {
      const subject = rowThreadSubject(row)
      if (subject) {
        takeOutOfDone(subject)
      }
    },
    [takeOutOfDone]
  )
  const reopen = useReopenThread(clients, focused, showToast, opened)
  const change = useCallback(
    (rows: readonly AgentListRow[], next: AgentActivityChange) => {
      if (rows.length === 0) {
        return
      }
      void applyActivity(rows, next).then((failures) => {
        const failure = failures[0]
        if (!failure) {
          return
        }
        const desktop = hosts.find((host) => host.id === failure.hostId)?.name
        failToast(
          showToast,
          failure.needsDesktopWindow && desktop
            ? t('agents.activity.needsWindow', 'Couldn’t update. Open Orca on {{desktop}}.', {
                desktop
              })
            : t('agents.activity.failed', 'Couldn’t update the agent list.')
        )
      })
    },
    [applyActivity, hosts, showToast, t]
  )
  const handlers = useMemo<AgentListRowHandlers>(
    () => ({
      onOpen: (row) => {
        if (row.thread?.closed) {
          void reopen(row, row.thread.closed)
          return
        }
        // Like desktop opening a pane; a refusal here isn't worth interrupting the open.
        if (!isOpeningUnasked() && (row.unread || row.thread?.state === 'woke')) {
          void applyActivity([row], { unread: false })
        }
        opened(row)
        open(row, true)
      },
      onLongPress: (row, asThread = false) => setHeld({ row, asThread }),
      // Only rows the desktop gave a verdict for; the phone never invents read state.
      onSetRead: (rows, read) =>
        change(
          rows.filter((row) => row.unread !== undefined),
          { unread: !read }
        ),
      onClear: (rows) =>
        change(
          rows.filter((row) => row.clearable),
          { cleared: true }
        ),
      thread: threads.handlers
    }),
    [applyActivity, change, open, opened, reopen, threads.handlers]
  )

  const target = held?.row
  const title = target?.title
  // Without its Markdown marks, as the row has it.
  const heldTitle = held?.asThread ? markdownPreviewLine(held.row.title) || title : title
  const offlineHint = target?.offline
    ? t('agents.actions.offlineHint', 'Its desktop is offline.')
    : undefined
  const actions = (row: AgentListRow): ActionSheetAction[] => {
    const openRows: ActionSheetAction[] = [
      {
        id: 'open',
        label: t('agents.actions.open', 'Open'),
        icon: ArrowUpRight,
        disabled: row.offline,
        hint: offlineHint,
        closeBeforePress: true,
        onPress: () => handlers.onOpen(row)
      },
      {
        id: 'workspace',
        label: t('agents.actions.goToWorkspace', 'Go to workspace'),
        icon: Folder,
        disabled: row.offline,
        hint: offlineHint,
        closeBeforePress: true,
        onPress: () => open(row, false)
      }
    ]
    const read: ActionSheetAction[] =
      row.unread === undefined
        ? []
        : [
            {
              id: 'read',
              label: row.unread
                ? t('agents.actions.markRead', 'Mark as read')
                : t('agents.actions.markUnread', 'Mark as unread'),
              icon: row.unread ? Eye : EyeOff,
              onPress: () => handlers.onSetRead([row], row.unread === true)
            }
          ]
    const copy: ActionSheetAction = {
      id: 'copy-title',
      label: t('agents.actions.copyTitle', 'Copy title'),
      icon: Copy,
      closeBeforePress: true,
      onPress: () => {
        void clipboard.writeText(title ?? '').then(
          () => showToast(t('agents.actions.copied', 'Copied')),
          () => Alert.alert(t('agents.actions.copyFailed', 'Couldn’t copy the title'))
        )
      }
    }
    const subject = held?.asThread ? rowThreadSubject(row) : null
    if (subject) {
      const inGroup = (group: string, rows: ActionSheetAction[]) =>
        rows.map((action) => ({ ...action, group }))
      return [
        ...inGroup('thread', [
          ...(row.place === 'open' ? read : []),
          ...threadMenuActions(subject, handlers.thread, t, row.offline)
        ]),
        ...inGroup('open', [...openRows, copy]),
        ...inGroup('delete', [
          {
            id: 'delete',
            label: t('agents.threads.delete', 'Delete thread'),
            icon: Trash2,
            destructive: true,
            disabled: row.offline,
            hint: offlineHint,
            closeBeforePress: true,
            onPress: () => handlers.thread.onDelete(subject)
          }
        ])
      ]
    }
    return [
      ...openRows,
      ...read,
      copy,
      ...(row.clearable
        ? [
            {
              id: 'clear',
              label: t('agents.actions.clear', 'Clear from list'),
              icon: X,
              onPress: () => handlers.onClear([row])
            }
          ]
        : [])
    ]
  }
  const sheet = (
    <>
      <ActionSheetModal
        visible={held !== null}
        title={heldTitle}
        titleLines={held?.asThread ? 3 : undefined}
        message={target?.entry.workspaceName}
        actions={target ? actions(target) : []}
        onClose={() => setHeld(null)}
      />
      {threads.sheets}
    </>
  )
  return {
    handlers,
    sheet,
    message,
    toast: { message, action },
    showPutAside: threads.showPutAside
  }
}
