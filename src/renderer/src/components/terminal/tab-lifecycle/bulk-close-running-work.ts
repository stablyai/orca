import { useAppStore } from '@/store'
import { structuredAgentSessionHasWork } from '@/lib/agent-session/structured-agent-session-busy'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'
import {
  chatKeepsRunningOnClose,
  threadsListsChat
} from '@/lib/workspace/tabs/close/chat-close-exemptions'
import { probePtyRunningWork } from './pty-running-work-probe'
import { busyPtyIdsForClose } from './running-terminal-close-guard'
import { collectTabPtyIds, RUNNING_CLOSE_PROBE_TIMEOUT_MS } from './terminal-close-ptys'

const STALE_ANSWER_MS = 250

/**
 * The tabs a single close would ask about before stopping their work.
 * All checks together take at most RUNNING_CLOSE_PROBE_TIMEOUT_MS; a tab still unconfirmed then counts as running.
 */
export async function tabIdsWithRunningWork(
  worktreeId: string,
  tabIds: readonly string[]
): Promise<string[]> {
  const state = useAppStore.getState()
  if (state.settings?.skipCloseTerminalWithRunningProcessConfirm === true) {
    return []
  }
  const tabByAnyId = new Map(
    (state.unifiedTabsByWorktree[worktreeId] ?? []).flatMap((tab) => [
      [tab.entityId, tab] as const,
      [tab.id, tab] as const
    ])
  )
  const hasRunningWork = async (id: string, timeoutMs: number): Promise<boolean> => {
    const tab = tabByAnyId.get(id)
    if (tab?.contentType === 'agent-session') {
      return (
        !isBotChatTab(tab, state) &&
        !chatKeepsRunningOnClose(state, tab) &&
        (await structuredAgentSessionHasWork(worktreeId, tab, timeoutMs)) &&
        !threadsListsChat(useAppStore.getState(), tab)
      )
    }
    // A terminal can be in the strip before its unified row lands.
    if (tab && tab.contentType !== 'terminal') {
      return false
    }
    const terminalTabId = tab?.entityId ?? id
    const probes = await probePtyRunningWork(
      collectTabPtyIds(useAppStore.getState(), terminalTabId),
      { timeoutMs }
    )
    return busyPtyIdsForClose(terminalTabId, probes).length > 0
  }
  const deadline = Date.now() + RUNNING_CLOSE_PROBE_TIMEOUT_MS
  let unconfirmed = tabIds
  const idleSince = new Map<string, number>()
  while (unconfirmed.length > 0) {
    const timeoutMs = deadline - Date.now()
    if (timeoutMs <= 0) {
      return [...unconfirmed]
    }
    const running = await Promise.all(
      unconfirmed.map(async (id) => {
        const busy = await hasRunningWork(id, timeoutMs)
        idleSince.set(id, Date.now())
        return busy
      })
    )
    if (running.includes(true)) {
      return unconfirmed.filter((_, index) => running[index])
    }
    // Work can start in a tab that answered early while a slow host kept the others waiting.
    const staleBefore = Date.now() - STALE_ANSWER_MS
    unconfirmed = tabIds.filter((id) => idleSince.get(id)! < staleBefore)
  }
  return []
}
