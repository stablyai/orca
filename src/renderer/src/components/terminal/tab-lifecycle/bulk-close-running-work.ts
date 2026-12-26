import { useAppStore } from '@/store'
import { admitStructuredAgentSession } from '@/lib/agent-session/structured-agent-session-busy'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'
import {
  chatKeepsRunningOnClose,
  threadsListsChat
} from '@/lib/workspace/tabs/close/chat-close-exemptions'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { probePtyRunningWork } from './pty-running-work-probe'
import { busyPtyIdsForClose } from './running-terminal-close-guard'
import { collectTabPtyIds, RUNNING_CLOSE_PROBE_TIMEOUT_MS } from './terminal-close-ptys'

const STALE_ANSWER_MS = 250

async function chatHasRunningWork(worktreeId: string, chat: Tab): Promise<boolean> {
  // An admission that ends without an answer proves nothing, so it counts as running.
  let running = true
  await admitStructuredAgentSession(worktreeId, chat, 'bulk-close', (busy) => {
    running = busy
  })
  return running && !threadsListsChat(useAppStore.getState(), chat)
}

/** The tabs a single close would ask about before stopping their work. Each tab waits no longer than that close does. */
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
  const hasRunningWork = async (id: string): Promise<boolean> => {
    const tab = tabByAnyId.get(id)
    if (tab?.contentType === 'agent-session') {
      return (
        !isBotChatTab(tab, state) &&
        !chatKeepsRunningOnClose(state, tab) &&
        (await chatHasRunningWork(worktreeId, tab))
      )
    }
    // A terminal can be in the strip before its unified row lands.
    if (tab && tab.contentType !== 'terminal') {
      return false
    }
    const terminalTabId = tab?.entityId ?? id
    const probes = await probePtyRunningWork(
      collectTabPtyIds(useAppStore.getState(), terminalTabId),
      { timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS }
    )
    return busyPtyIdsForClose(terminalTabId, probes).length > 0
  }
  const check = (ids: readonly string[]) =>
    Promise.all(
      ids.map(async (id) => ({ id, running: await hasRunningWork(id), answeredAt: Date.now() }))
    )
  const runningIds = (answers: Awaited<ReturnType<typeof check>>): string[] =>
    answers.filter((answer) => answer.running).map((answer) => answer.id)

  const answers = await check(tabIds)
  const running = runningIds(answers)
  if (running.length > 0) {
    return running
  }
  // Work can start in a tab that answered early while a slow host kept the others waiting.
  const staleBefore = Date.now() - STALE_ANSWER_MS
  return runningIds(
    await check(answers.filter((answer) => answer.answeredAt < staleBefore).map(({ id }) => id))
  )
}
