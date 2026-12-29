import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { isNamedAgentForeground } from '#shared/agent-status/process/agent-process-recognition'
import { probePtyRunningWorkWithInspection } from '#shared/terminal/pty/lifecycle/pty-running-work-probe'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ThreadIdentity } from '#shared/threads/thread-record'
import { mobileChatTabId } from '../session-tabs/chat/agent-session-tab-identity'
import type { ThreadsDeps } from './threads-contract'

const PROBE_TIMEOUT_MS = 4000

type CloseDeps = Pick<ThreadsDeps, 'records' | 'queries' | 'tabClose'>

/** A shell can run something besides its agent, which closing would end for good. */
async function runsOtherWork(deps: CloseDeps, handle: string, agent: string): Promise<boolean> {
  const [probe] = await probePtyRunningWorkWithInspection(
    [handle],
    { timeoutMs: PROBE_TIMEOUT_MS },
    (terminal) => deps.queries.inspectTerminalProcess(terminal, { scanChildProcesses: true })
  )
  if (!probe || probe.verdict === 'unverifiable') {
    return true
  }
  return (
    probe.verdict === 'live' &&
    !(isAiVaultAgent(agent) && isNamedAgentForeground(probe.foregroundProcess, agent))
  )
}

async function closeTab(deps: CloseDeps, workspace: string, tabId: string): Promise<ThreadClose> {
  const close = { person: 'owner', reason: 'user' } as const
  const result = await deps.tabClose.closeMobileSessionTab(`id:${workspace}`, tabId, close)
  return result.closed && result.retirementConfirmed && !result.refused ? 'closed' : 'failed'
}

export type ThreadClose = 'closed' | 'skipped' | 'failed'

/** Closes only this thread's pane, and only while `current` says it is still the thread that was chosen. */
export async function closeThreadPane(
  deps: CloseDeps,
  { chat, pane, agent, workspace }: ThreadIdentity,
  { current, onlyIfIdle }: { current: () => boolean; onlyIfIdle: boolean }
): Promise<ThreadClose> {
  if (chat) {
    if (!current() || !getStructuredAgentSessionHost()?.deps.store.isSessionTabVisible(chat)) {
      return 'skipped'
    }
    return closeTab(deps, workspace, mobileChatTabId(chat))
  }
  const handle = deps.records.getTerminalHandleForPaneKey(pane)
  const leaf = parsePaneKey(pane)
  if (!handle && !onlyIfIdle && leaf) {
    // Asleep: only its tab is left to close.
    return closeTab(deps, workspace, `${leaf.tabId}::${leaf.leafId}`)
  }
  if (!handle || (onlyIfIdle && (await runsOtherWork(deps, handle, agent))) || !current()) {
    return 'skipped'
  }
  const { ptyKilled, ptyStopVerdict, pendingKillRecorded } =
    await deps.tabClose.closeTerminal(handle)
  return ptyKilled && !ptyStopVerdict && !pendingKillRecorded ? 'closed' : 'failed'
}
