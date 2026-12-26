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

async function tabHasRunningWork(
  worktreeId: string,
  id: string,
  timeoutMs: number
): Promise<boolean> {
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const tab =
    tabs.find((candidate) => candidate.id === id) ??
    tabs.find((candidate) => candidate.entityId === id)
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
  const probes = await probePtyRunningWork(collectTabPtyIds(state, terminalTabId), { timeoutMs })
  return busyPtyIdsForClose(terminalTabId, probes).length > 0
}

/**
 * Whether a single close would ask before stopping the work in any of the tabs still selected.
 * All checks together take at most RUNNING_CLOSE_PROBE_TIMEOUT_MS; tabs still unconfirmed then count as running.
 */
export async function selectedTabsHaveRunningWork(
  worktreeId: string,
  selectTabIds: () => string[]
): Promise<boolean> {
  const deadline = Date.now() + RUNNING_CLOSE_PROBE_TIMEOUT_MS
  const idleAnswers = new Map<string, { at: number; tookMs: number }>()
  const tookMs = (id: string): number => idleAnswers.get(id)?.tookMs ?? 0
  for (;;) {
    const tabIds = selectTabIds()
    // Work can start in a tab that answered early while a slow host kept the others waiting.
    const staleBefore = Date.now() - STALE_ANSWER_MS
    const stale = tabIds.filter((id) => (idleAnswers.get(id)?.at ?? 0) < staleBefore)
    if (stale.length === 0) {
      return false
    }
    if (Date.now() >= deadline) {
      return true
    }
    // A slow re-check would outlast the fresh answers, so it repeats them too, timed to end together.
    const checking = stale.some((id) => tookMs(id) > STALE_ANSWER_MS) ? tabIds : stale
    const slowestMs = Math.max(...checking.map(tookMs))
    const runningIds = new Set<string>()
    await Promise.all(
      checking.map(async (id) => {
        const headStartMs = slowestMs - tookMs(id)
        if (headStartMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, headStartMs))
        }
        const startedAt = Date.now()
        const timeoutMs = deadline - startedAt
        if (timeoutMs <= 0 || (await tabHasRunningWork(worktreeId, id, timeoutMs))) {
          idleAnswers.delete(id)
          runningIds.add(id)
          return
        }
        idleAnswers.set(id, { at: Date.now(), tookMs: Date.now() - startedAt })
      })
    )
    if (selectTabIds().some((id) => runningIds.has(id))) {
      return true
    }
  }
}
