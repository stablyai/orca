import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess
} from '#shared/agent-status/process/agent-process-recognition'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { beginPendingArchive } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { subscribeAppStoreEntry } from '@/store/use-app-store-keys'
import { probePtyRunningWork } from '@/components/terminal/tab-lifecycle/pty-running-work-probe'
import { RUNNING_CLOSE_PROBE_TIMEOUT_MS } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { closedChatRecording } from '@/store/slices/tabs/recently-closed-chat-tabs'
import { closedTerminalTabSnapshot } from '@/store/terminals/tabs/recently-closed-terminal-tabs'
import { createThreadOwnerChangeCheck } from '../start-thread'
import type { SavedThread, SidebarThread } from '../thread-record'

/** Whether a thread can come back once its pane is closed. */
export function canReopenThread(saved: SavedThread): boolean {
  return Boolean(
    !saved.pendingClose && (saved.chat || (saved.provider && isAiVaultAgent(saved.agent)))
  )
}

/** Whether the thread's terminal runs, or may run, something besides its agent, which closing would kill for good. */
export async function runsOtherWork({ paneKey }: SidebarThread): Promise<boolean> {
  const pane = parsePaneKey(paneKey)
  const { terminalLayoutsByTabId, agentStatusByPaneKey } = useAppStore.getState()
  const ptyId = pane && terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
  if (!ptyId) {
    return false
  }
  const agentLeft = !agentStatusByPaneKey.has(paneKey)
  const [probe] = await probePtyRunningWork([ptyId], { timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS })
  if (!probe || probe.verdict === 'unverifiable') {
    return true
  }
  if (probe.verdict === 'exited') {
    return false
  }
  const process = probe.foregroundProcess
  return (
    agentLeft ||
    process === undefined ||
    (!recognizeAgentProcess(process) && !isAgentForegroundWrapperProcess(process))
  )
}

/** Lets Reopen closed tab bring a terminal back from the moment its tab goes; its host may confirm much later. */
function recordTerminalOnceClosed(
  { tab }: SidebarThread,
  { workspace, host }: SavedThread,
  stale: () => boolean,
  finish: () => void
): () => void {
  const openTab = () =>
    useAppStore.getState().tabsByWorktree[workspace]?.find(({ id }) => id === tab.id)
  const terminal = openTab()
  if (!terminal) {
    return () => {}
  }
  const snapshot = closedTerminalTabSnapshot(useAppStore.getState(), workspace, terminal, host)
  const latest = () => useAppStore.getState().recentlyClosedTerminalTabsByWorktree[workspace]?.[0]
  const previous = latest()
  // Other split panes keep the tab open, and then nothing is recorded.
  const stop = subscribeAppStoreEntry('tabsByWorktree', workspace, () => {
    if (!openTab()) {
      stop()
      // A close relayed back through this window already recorded its own snapshot.
      const recorded = latest()
      if (!stale() && (recorded === previous || recorded?.sourceTabId !== tab.id)) {
        appStoreActions.recordClosedTerminalTab(workspace, snapshot)
      }
      finish()
    }
  })
  return stop
}

/** Recorded only once its host confirms: a close still running would take a reopened chat with it. */
function chatRecording({ workspace, chat, host }: SavedThread): () => void {
  const tab = chat && findChatTabOnHost(useAppStore.getState(), workspace, chat, host)
  return tab ? closedChatRecording(useAppStore.getState, tab, true) : () => {}
}

/** Closes the pane of a thread just archived. False when the close could not be confirmed. */
export async function closeArchivedPane(
  thread: SidebarThread,
  record: SavedThread,
  /** The thread's record now, or undefined once it runs again. */
  idleRecord: () => SavedThread | undefined
): Promise<boolean> {
  const stale = createThreadOwnerChangeCheck(record.host)
  const stillArchived = () => {
    const now = idleRecord()
    return !stale() && now?.key === record.key && now.turn === record.turn && now.done === true
  }
  let stopRecording: (() => void) | undefined
  const finish = beginPendingArchive(record.workspace)
  try {
    const { prepareThreadClose } = await import('../close-thread')
    const plan = await prepareThreadClose(thread, record)
    const recordClosedChat = chatRecording(record)
    const closed = await plan.close(() => {
      if (!stillArchived()) {
        throw new Error('Thread changed before close')
      }
      plan.check()
      if (!record.chat) {
        stopRecording ??= recordTerminalOnceClosed(thread, record, stale, finish)
      }
    })
    if (closed && !stale()) {
      recordClosedChat()
    }
    return closed
  } catch {
    // Restored or prompted meanwhile: the pane stays on purpose.
    return !stillArchived()
  } finally {
    stopRecording?.()
    finish()
  }
}
