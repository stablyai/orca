import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isAgentForegroundProcess,
  recognizeCustomCliAgentProcess
} from '#shared/agent-status/process/agent-process-recognition'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { beginPendingArchive } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { subscribeAppStoreEntry } from '@/store/use-app-store-keys'
import { survivingTabIndex } from '@/store/slices/tabs/recently-closed-tab-position'
import { closedChatRecording } from '@/store/slices/tabs/recently-closed-chat-tabs'
import { closedTerminalTabSnapshot } from '@/store/terminals/tabs/recently-closed-terminal-tabs'
import { shallow } from '@/store/shallow'
import { probePtyRunningWork } from '@/components/terminal/tab-lifecycle/pty-running-work-probe'
import { RUNNING_CLOSE_PROBE_TIMEOUT_MS } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { threadSurface } from '../thread-surface'
import { createThreadOwnerChangeCheck } from '../start-thread'
import type { SavedThread, SidebarThread } from '../thread-record'

import { canReopenThread } from '../can-reopen-thread'

export { canReopenThread }

/** A write can outlive the chat tab or PTY that the user marked done. */
export function prepareArchiveClose(thread: SidebarThread, record: SavedThread) {
  const original = threadSurface(thread.paneKey, record)
  const stale = createThreadOwnerChangeCheck(record.host)
  const current = () => !stale() && shallow(original, threadSurface(thread.paneKey, record))
  const canClose =
    canReopenThread(record) &&
    original &&
    (record.chat || (original.ptyId && original.createdAt === thread.tab.createdAt))
  return {
    current,
    run: (stillArchived: () => boolean, onDispatch: () => void) =>
      canClose
        ? closeArchivedPane(
            thread,
            record,
            original.ptyId ?? null,
            () => current() && stillArchived(),
            onDispatch
          )
        : ('skipped' as const)
  }
}

/** A shell may now run something besides its agent, which closing would kill for good. */
async function runsOtherWork(record: SavedThread, ptyId: string): Promise<boolean> {
  const [probe] = await probePtyRunningWork([ptyId], { timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS })
  if (probe?.ptyId !== ptyId || probe.verdict === 'unverifiable') {
    return true
  }
  if (probe.verdict === 'exited') {
    return false
  }
  const entry = useAppStore.getState().agentStatusByPaneKey.get(record.pane)
  const expectedForeground = isTuiAgent(record.agent)
    ? isAgentForegroundProcess(probe.foregroundProcess, record.agent)
    : recognizeCustomCliAgentProcess(probe.foregroundProcess)?.agent === record.agent
  return (
    !entry ||
    (entry.agentType !== undefined && entry.agentType !== record.agent) ||
    (entry.providerSession !== undefined && entry.providerSession.id !== record.provider) ||
    (entry.turnStartedAt !== undefined && entry.turnStartedAt > (record.turn || record.at)) ||
    !isAiVaultAgent(record.agent) ||
    !expectedForeground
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
  const position = snapshot.position
  const groupOrder = () =>
    useAppStore
      .getState()
      .groupsByWorktree[workspace]?.find((group) => group.id === position?.groupId)?.tabOrder
  const barOrder = () => useAppStore.getState().tabBarOrderByWorktree[workspace]
  const groupBefore = groupOrder()
  const barBefore = barOrder()
  const latest = () => useAppStore.getState().recentlyClosedTerminalTabsByWorktree[workspace]?.[0]
  const previous = latest()
  // Other split panes keep the tab open, and then nothing is recorded.
  const stop = subscribeAppStoreEntry('tabsByWorktree', workspace, () => {
    if (!openTab()) {
      stop()
      // A close relayed back through this window already recorded its own snapshot.
      const recorded = latest()
      if (!stale() && (recorded === previous || recorded?.sourceTabId !== tab.id)) {
        if (position) {
          position.groupIndex = survivingTabIndex(groupBefore, groupOrder(), position.groupIndex)
          position.tabBarIndex = survivingTabIndex(barBefore, barOrder(), position.tabBarIndex)
        }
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
  return tab ? closedChatRecording(useAppStore.getState, tab, 'archive') : () => {}
}

/** Skipped panes stay open. Only a confirmed close needs a reopen on Undo. */
async function closeArchivedPane(
  thread: SidebarThread,
  record: SavedThread,
  ptyId: string | null,
  safe: () => boolean,
  onDispatch: () => void
): Promise<'closed' | 'skipped' | 'failed'> {
  const stale = createThreadOwnerChangeCheck(record.host)
  let stopRecording: (() => void) | undefined
  const finish = beginPendingArchive(record.workspace)
  try {
    const { prepareThreadClose } = await import('../close-thread')
    if (!safe()) {
      return 'skipped'
    }
    const plan = await prepareThreadClose(thread, record)
    if (ptyId && (plan.boundPtyId !== ptyId || !safe() || (await runsOtherWork(record, ptyId)))) {
      return 'skipped'
    }
    const recordClosedChat = chatRecording(record)
    const closed = await plan.close(() => {
      if (!safe()) {
        throw new Error('Thread changed before close')
      }
      plan.check()
      if (!record.chat) {
        stopRecording ??= recordTerminalOnceClosed(thread, record, stale, finish)
      }
      onDispatch()
    })
    if (closed && !stale()) {
      recordClosedChat()
    }
    return closed ? 'closed' : 'failed'
  } catch {
    return safe() ? 'failed' : 'skipped'
  } finally {
    stopRecording?.()
    finish()
  }
}
