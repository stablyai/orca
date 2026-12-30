import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { isNamedAgentForeground } from '#shared/agent-status/process/agent-process-recognition'
import { probePtyRunningWorkWithInspection } from '#shared/terminal/pty/lifecycle/pty-running-work-probe'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ThreadIdentity } from '#shared/threads/thread-record'
import { mobileChatTabId } from '../session-tabs/chat/agent-session-tab-identity'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { SessionTabClosing } from '../session-lifecycle/close/session-tab-closing-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import { heldLaunchConfig, type PtyLaunchFacts } from '../terminal/launch/launch-evidence'
import { isAgentOnlyJob } from './agent-only-job'

const PROBE_TIMEOUT_MS = 4000

type CloseDeps = {
  records: Pick<TerminalRecords, 'getTerminalHandleForPaneKey' | 'getPtyRecordForPaneKey'>
  queries: Pick<TerminalQueries, 'inspectTerminalProcess'>
  tabClose: Pick<SessionTabClosing, 'closeTerminal' | 'closeMobileSessionTab'>
  ptyHost: Pick<PtyHost, 'ptyController'>
  host: Pick<RuntimeHost, 'store'>
}

/** A server that restarted under the terminal knows its launch only from the pane's saved resume. */
function launchCommandOf(
  { store }: CloseDeps['host'],
  pane: string,
  pty: PtyLaunchFacts | null,
  agent: string
): string | undefined {
  const known = heldLaunchConfig(pty, agent) ?? pty?.launchConfig
  if (known?.agentCommand) {
    return known.agentCommand
  }
  for (const hostId of store?.getWorkspaceSessionHostIds() ?? []) {
    const saved = store?.getWorkspaceSession(hostId).sleepingAgentSessionsByPaneKey?.[pane]
    if (saved?.agent === agent) {
      return saved.launchConfig?.agentCommand
    }
  }
  return undefined
}

/** A shell can run something besides its agent, in front or in the background, which closing would end for good. */
async function runsOtherWork(
  { queries, records, ptyHost, host }: CloseDeps,
  handle: string,
  { agent, pane }: ThreadIdentity
): Promise<boolean> {
  const [probe] = await probePtyRunningWorkWithInspection(
    [handle],
    { timeoutMs: PROBE_TIMEOUT_MS },
    (terminal) => queries.inspectTerminalProcess(terminal, { scanChildProcesses: true })
  )
  if (probe?.verdict !== 'live') {
    return true
  }
  const pty = records.getPtyRecordForPaneKey(pane)
  const ptyId = pty?.ptyId
  const launchCommand = launchCommandOf(host, pane, pty, agent)
  return !(
    ptyId &&
    // Orca's own launch lines are judged by the agent's command in them.
    !(launchCommand === undefined && pty.launchHasMoreSteps) &&
    isAiVaultAgent(agent) &&
    isNamedAgentForeground(probe.foregroundProcess, agent) &&
    (await isAgentOnlyJob(ptyHost, ptyId, agent, launchCommand))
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
  thread: ThreadIdentity,
  { current, onlyIfIdle }: { current: () => boolean; onlyIfIdle: boolean }
): Promise<ThreadClose> {
  const { chat, pane, workspace } = thread
  if (chat) {
    if (!current() || !getStructuredAgentSessionHost()?.deps.store.isSessionTabVisible(chat)) {
      return 'skipped'
    }
    return closeTab(deps, workspace, mobileChatTabId(chat))
  }
  const handle = deps.records.getTerminalHandleForPaneKey(pane)
  const leaf = parsePaneKey(pane)
  if (!handle && !onlyIfIdle && leaf && current()) {
    // Asleep: only its tab is left to close.
    return closeTab(deps, workspace, `${leaf.tabId}::${leaf.leafId}`)
  }
  if (!handle || (onlyIfIdle && (await runsOtherWork(deps, handle, thread))) || !current()) {
    return 'skipped'
  }
  const { ptyKilled, ptyStopVerdict, pendingKillRecorded } =
    await deps.tabClose.closeTerminal(handle)
  return ptyKilled && !ptyStopVerdict && !pendingKillRecorded ? 'closed' : 'failed'
}
