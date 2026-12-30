import { useAppStore } from '@/store'
import {
  structuredAgentSessionHasWork,
  watchStructuredAgentSessionWork
} from '@/lib/agent-session/structured-agent-session-busy'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'
import {
  chatKeepsRunningOnClose,
  threadsListsChat
} from '@/lib/workspace/tabs/close/chat-close-exemptions'
import { probePtyRunningWork } from './pty-running-work-probe'
import { busyPtyIdsForClose } from './running-terminal-close-guard'
import { collectTabPtyIds, RUNNING_CLOSE_PROBE_TIMEOUT_MS } from './terminal-close-ptys'

const STALE_ANSWER_MS = 250

type TabCheck = { running: boolean; startedWork?: () => boolean }

async function checkTab(worktreeId: string, id: string, timeoutMs: number): Promise<TabCheck> {
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const tab =
    tabs.find((candidate) => candidate.id === id) ??
    tabs.find((candidate) => candidate.entityId === id)
  if (tab?.contentType === 'agent-session') {
    if (isBotChatTab(tab, state) || chatKeepsRunningOnClose(state, tab)) {
      return { running: false }
    }
    const startedWork = watchStructuredAgentSessionWork(worktreeId, tab)
    const running = await structuredAgentSessionHasWork(worktreeId, tab, timeoutMs)
    return threadsListsChat(useAppStore.getState(), tab)
      ? { running: false }
      : { running, startedWork }
  }
  // A terminal can be in the strip before its unified row lands.
  if (tab && tab.contentType !== 'terminal') {
    return { running: false }
  }
  const terminalTabId = tab?.entityId ?? id
  const probes = await probePtyRunningWork(collectTabPtyIds(state, terminalTabId), {
    timeoutMs,
    leaveStoppedHost: true
  })
  return { running: busyPtyIdsForClose(terminalTabId, probes).length > 0 }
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
  const idleAnswers = new Map<string, { at: number; tookMs: number; startedWork?: () => boolean }>()
  const tookMs = (id: string): number => idleAnswers.get(id)?.tookMs ?? 0
  for (;;) {
    const tabIds = selectTabIds()
    // Work can start in a tab that answered early while a slow host kept the others waiting.
    const staleBefore = Date.now() - STALE_ANSWER_MS
    const stale = tabIds.filter((id) => (idleAnswers.get(id)?.at ?? 0) < staleBefore)
    if (stale.length === 0) {
      // A chat can start a send after its answer, while that answer is still fresh.
      return tabIds.some((id) => idleAnswers.get(id)?.startedWork?.() === true)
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
        const headStartMs = Math.min(slowestMs - tookMs(id), deadline - Date.now())
        if (headStartMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, headStartMs))
        }
        const startedAt = Date.now()
        const timeoutMs = deadline - startedAt
        const answer = timeoutMs > 0 ? await checkTab(worktreeId, id, timeoutMs) : { running: true }
        // A send whose reply was lost may still reach the host after this answer, so keep the last watch's verdict.
        if (answer.running || idleAnswers.get(id)?.startedWork?.() === true) {
          idleAnswers.delete(id)
          runningIds.add(id)
          return
        }
        idleAnswers.set(id, {
          at: Date.now(),
          tookMs: Date.now() - startedAt,
          startedWork: answer.startedWork
        })
      })
    )
    if (selectTabIds().some((id) => runningIds.has(id))) {
      return true
    }
  }
}
