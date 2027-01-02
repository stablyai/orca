import { useMemo, useState } from 'react'
import { selectWorkspaceListOpen } from '@/components/app-rail/app-rail-layout'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useActivityThreadInputs } from '../../activity/threads/use-agent-pane-threads'
import { createSidebarThreadSelector } from './thread-inventory'
import { bindTitlePane, createPlainTerminalSelector } from './unified/plain-terminal-threads'
import { useThreadHistory } from './thread-history'
import { isLaunchRow, type DirectHosts } from './thread-record'
import { useBotWorkspaceCheck } from './use-bot-workspace-check'
import { useDeleteThread } from './use-delete-thread'
import { useThreadOpening } from './use-thread-opening'
import { useWithoutMovedCopies } from './use-without-moved-copies'

const nothing = () => {}

/** Every thread this window knows, its saved history, and how to open or delete one. */
export function useThreadsEngine({
  onOpen,
  visible,
  threadListOnly,
  listsTerminals,
  keepOpenThreads = false,
  directHosts
}: {
  onOpen: () => void
  visible: boolean
  threadListOnly: boolean
  listsTerminals: boolean
  /** Only closed threads settle on their own. */
  keepOpenThreads?: boolean
  /** Relayed WSL hosts also paired directly; a thread keeps one record across both routes. */
  directHosts?: DirectHosts
}) {
  const t = useTranslate()
  const hidden = useAppStoreFieldsWhen(
    !visible,
    ['pendingRevealWorktree', 'pendingRevealSidebarRow'],
    (state) => !state.pendingRevealWorktree && !state.pendingRevealSidebarRow,
    false
  )
  // Workspace cards already read live agents from their own projection.
  const historyOnly = hidden || !threadListOnly
  const inputs = useActivityThreadInputs(historyOnly ? 'history' : 'all', !historyOnly)
  const { storeData } = inputs
  const isBotWorkspace = useBotWorkspaceCheck(threadListOnly)
  const [sidebarThreads] = useState(createSidebarThreadSelector)
  const { rows, workers, workerIndexes, handles, attentionIndex, layout, present } = useMemo(
    () => sidebarThreads(inputs, t('threads.untitled', 'New thread'), isBotWorkspace, historyOnly),
    [inputs, historyOnly, t, isBotWorkspace, sidebarThreads]
  )
  const listOpen = useAppStoreFieldsWhen(
    listsTerminals && threadListOnly,
    ['activeView', 'appRailIntroStage', 'settings', 'sidebarOpen'],
    selectWorkspaceListOpen,
    false
  )
  // A folded thread list keeps its number keys, so its terminals must stay counted.
  const plainTerminalThreads = useMemo(
    () => createPlainTerminalSelector({ cardsShown: !threadListOnly, listsTerminals }),
    [listsTerminals, threadListOnly]
  )
  // An inactive split's title updates the live projection without replacing Activity's snapshot.
  const terminalTitle = t('threads.terminal', 'Terminal')
  // A launch without a hook still needs its real pane for notification routing.
  const bindLaunch = useMemo(
    () => keepOpenThreads && rows.some((thread) => thread.tab.launchAgent && isLaunchRow(thread)),
    [keepOpenThreads, rows]
  )
  const terminals = useAppStoreFieldsWhen(
    !hidden || listOpen || bindLaunch,
    ['agentStatusByPaneKey', 'unreadTerminalTabs'],
    ({ unreadTerminalTabs }) =>
      plainTerminalThreads(storeData, isBotWorkspace, terminalTitle, unreadTerminalTabs),
    null
  )
  const live = useMemo(() => {
    const all = terminals?.rows.length ? [...rows, ...terminals.rows] : rows
    if (!terminals?.titlePanes.size) {
      return all
    }
    return all.map((thread) => bindTitlePane(thread, terminals))
  }, [rows, terminals])
  const history = useWithoutMovedCopies(
    useThreadHistory(live, storeData, isBotWorkspace, workers, keepOpenThreads, directHosts)
  )
  const { open, cancelReopen } = useThreadOpening({
    history,
    visible: true,
    folded: false,
    toggleFold: nothing,
    onOpen,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  const { deleteThread } = useDeleteThread(history, cancelReopen)
  return {
    handles,
    attentionIndex,
    workerIndexes,
    layout,
    present,
    storeData,
    isBotWorkspace,
    history,
    deleteThread,
    open,
    cancelReopen
  }
}
