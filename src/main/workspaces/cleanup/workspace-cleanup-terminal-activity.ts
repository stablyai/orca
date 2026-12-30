import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { inspectPtyProviderProcess } from '../../providers/pty/process-inspection'
import { worktreePtyOwnership } from '../../providers/pty/worktree-ownership'
import type { RuntimeTerminalListResult } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalProcessInspection } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import {
  classifyTerminalProcessInspectionFailure,
  isClientOnlyUnverifiableInspection
} from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import { isTerminalLeafId, makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { movedPtyWorkspace } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { parsePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { summaryHostId } from './workspace-cleanup-folder-membership'
import type { WorkspaceCleanupBlocker } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceOverviewPart } from '../../runtime/workspaces/process-listing/workspace-overview-part'

export type WorkspaceCleanupTerminalActivity = 'idle' | 'running' | 'unknown'

/** Each pane's agent state from the host's agent rows; a pane with no row has no idle proof. */
export type WorkspaceCleanupPaneAgentStates = ReadonlyMap<string, AgentStatusState>

export function workspaceCleanupPaneAgentStates(
  summary: Pick<RuntimeWorktreePsSummary, 'agents'>
): WorkspaceCleanupPaneAgentStates {
  return new Map(summary.agents.map((agent) => [agent.paneKey, agent.state]))
}

export type WorkspaceCleanupTerminalRuntime = {
  parts: {
    host: { getLocalProvider(): IPtyProvider | null }
    queries: {
      listTerminals(
        worktreeSelector?: string,
        limit?: number,
        opts?: { requireFreshPtyLiveness?: boolean }
      ): Promise<RuntimeTerminalListResult>
    }
  }
}

const TERMINAL_LIST_LIMIT = 10_000
const PROVIDER_LIST_DEADLINE_MS = 5_000

/** Like the cleanup dialog: an idle shell is not running; an agent CLI needs its pane's finished turn. */
function classifyInspection(
  inspection: TerminalProcessInspection
): WorkspaceCleanupTerminalActivity | 'agent' {
  if (
    isClientOnlyUnverifiableInspection(inspection) ||
    inspection.childProcessEvidence === 'unverifiable'
  ) {
    return 'unknown'
  }
  const processName = inspection.foregroundProcess
  if (!inspection.hasChildProcesses && (!processName || isShellProcess(processName))) {
    return 'idle'
  }
  // Agent CLIs keep helper children (MCP servers), so an agent at its prompt and one mid-turn look alike.
  return recognizeAgentProcess(processName) ? 'agent' : 'running'
}

async function listWorktreePtyIds(
  runtime: WorkspaceCleanupTerminalRuntime,
  provider: IPtyProvider,
  worktreeId: string,
  extraPaths?: readonly string[]
): Promise<Map<string, string | null>> {
  const [listed, sessions] = await Promise.all([
    runtime.parts.queries.listTerminals(`id:${worktreeId}`, TERMINAL_LIST_LIMIT, {
      requireFreshPtyLiveness: true
    }),
    provider.listProcesses({
      deadlineMs: Date.now() + PROVIDER_LIST_DEADLINE_MS,
      ...(extraPaths?.length ? { includeUnrouted: true } : { worktreeId })
    })
  ])
  if (listed.truncated) {
    throw new Error('terminal_list_truncated')
  }
  // Pty id -> pane key; provider sessions the graph never bound have no pane.
  const ptyIds = new Map<string, string | null>()
  for (const terminal of listed.terminals) {
    if (terminal.verdict === 'unverifiable') {
      throw new Error('terminal_unverifiable')
    }
    if (terminal.ptyId && terminal.connected) {
      ptyIds.set(
        terminal.ptyId,
        isTerminalLeafId(terminal.leafId) ? makePaneKey(terminal.tabId, terminal.leafId) : null
      )
    }
  }
  // Removal's teardown also stops provider sessions the graph never bound; inspect what it would stop.
  const owned = worktreePtyOwnership(worktreeId)
  const matchesUnroutedPath = (session: (typeof sessions)[number]): boolean => {
    if (
      !extraPaths?.length ||
      session.worktreeId !== undefined ||
      movedPtyWorkspace(session.id) ||
      parsePtySessionId(session.id).worktreeId !== null ||
      !session.cwd
    ) {
      return false
    }
    const cwd =
      session.wslDistro && session.cwd.startsWith('/')
        ? toWindowsWslPath(session.cwd, session.wslDistro)
        : session.cwd
    return extraPaths.some((dir) => isPathInsideOrEqual(dir, cwd))
  }
  for (const session of sessions) {
    if ((owned(session) || matchesUnroutedPath(session)) && !ptyIds.has(session.id)) {
      ptyIds.set(session.id, null)
    }
  }
  return ptyIds
}

/** What removal would stop, judged from its processes alone: agent CLIs still need their panes' turns. */
type WorkspaceCleanupTerminalInspection = {
  activity: WorkspaceCleanupTerminalActivity
  agentPaneKeys: readonly string[]
}

/** Given agent rows, stops at the first agent pane still mid-turn; otherwise collects the agent panes
 * for rows read later. */
async function inspectWorkspaceCleanupTerminals(
  runtime: WorkspaceCleanupTerminalRuntime,
  worktreeId: string,
  paneAgentStates?: WorkspaceCleanupPaneAgentStates,
  extraPaths?: readonly string[]
): Promise<WorkspaceCleanupTerminalInspection> {
  const provider = runtime.parts.host.getLocalProvider()
  if (!provider) {
    return { activity: 'unknown', agentPaneKeys: [] }
  }
  let ptyIds: Map<string, string | null>
  try {
    ptyIds = await listWorktreePtyIds(runtime, provider, worktreeId, extraPaths)
  } catch {
    return { activity: 'unknown', agentPaneKeys: [] }
  }
  let unknown = false
  const agentPaneKeys: string[] = []
  for (const [ptyId, paneKey] of ptyIds) {
    let inspection: TerminalProcessInspection
    try {
      // Teardown stops sessions no window has reattached since a relaunch, so inspect those too.
      inspection = await inspectPtyProviderProcess(provider, ptyId, {
        scanChildProcesses: true,
        includeUnattached: true
      })
    } catch (error) {
      if (classifyTerminalProcessInspectionFailure(error) === 'terminal_gone') {
        continue
      }
      unknown = true
      continue
    }
    const activity = classifyInspection(inspection)
    if (activity === 'agent' && paneKey) {
      if (paneAgentStates && paneAgentStates.get(paneKey) !== 'done') {
        return { activity: 'running', agentPaneKeys: [] }
      }
      agentPaneKeys.push(paneKey)
      continue
    }
    if (activity === 'running' || activity === 'agent') {
      return { activity: 'running', agentPaneKeys: [] }
    }
    unknown ||= activity === 'unknown'
  }
  return { activity: unknown ? 'unknown' : 'idle', agentPaneKeys }
}

/** An agent CLI is idle only once its pane's turn is done. */
function resolveWorkspaceCleanupTerminalActivity(
  { activity, agentPaneKeys }: WorkspaceCleanupTerminalInspection,
  paneAgentStates: WorkspaceCleanupPaneAgentStates
): WorkspaceCleanupTerminalActivity {
  return agentPaneKeys.some((paneKey) => paneAgentStates.get(paneKey) !== 'done')
    ? 'running'
    : activity
}

/** Whether any terminal removal would stop is doing work; any doubt reads as 'unknown'. */
export async function readWorkspaceCleanupTerminalActivity(
  runtime: WorkspaceCleanupTerminalRuntime,
  worktreeId: string,
  paneAgentStates: WorkspaceCleanupPaneAgentStates,
  extraPaths?: readonly string[]
): Promise<WorkspaceCleanupTerminalActivity> {
  return (await inspectWorkspaceCleanupTerminals(runtime, worktreeId, paneAgentStates, extraPaths))
    .activity
}

export const TERMINAL_ACTIVITY_BLOCKER: Readonly<
  Record<WorkspaceCleanupTerminalActivity, WorkspaceCleanupBlocker | null>
> = { idle: null, running: 'running-terminal', unknown: 'terminal-liveness-unknown' }

/** This host's fresh `worktree.ps` row and what its terminals add to it; the evaluator ranks the causes. */
export type WorkspaceCleanupRemovalEvidence = {
  summary: RuntimeWorktreePsSummary
  terminalBlocker: WorkspaceCleanupBlocker | null
}

/** Removal's own idle proof, read right before it stops the terminals: the decision's agent rows can be
 * minutes old by then, and a turn that started since leaves the process tree unchanged. Null when the
 * row can't be read, so nothing can prove the workspace idle. */
export async function readWorkspaceCleanupRemovalEvidence(
  runtime: WorkspaceCleanupTerminalRuntime,
  overview: Pick<WorkspaceOverviewPart, 'getWorktreePs'>,
  worktreeId: string,
  extraPaths?: readonly string[]
): Promise<WorkspaceCleanupRemovalEvidence | null> {
  const inspection = await inspectWorkspaceCleanupTerminals(
    runtime,
    worktreeId,
    undefined,
    extraPaths
  )
  // Read after the inspections, closest to the answer. Scoped to one worktree, so the default page holds
  // its row on every host; cleanup removes this host's.
  const ps = await overview.getWorktreePs(undefined, true, false, worktreeId).catch((error) => {
    console.warn('[workspace-cleanup] worktree.ps unreadable; keeping workspace', error)
    return null
  })
  const summary = ps?.worktrees.find(
    (row) => row.worktreeId === worktreeId && summaryHostId(row) === LOCAL_EXECUTION_HOST_ID
  )
  if (!summary) {
    return null
  }
  return {
    summary,
    terminalBlocker:
      TERMINAL_ACTIVITY_BLOCKER[
        resolveWorkspaceCleanupTerminalActivity(
          inspection,
          workspaceCleanupPaneAgentStates(summary)
        )
      ]
  }
}

/** Post-teardown terminal verification for folder workspaces: any surviving PTY or unreadable state blocks deletion. */
export async function readWorkspaceCleanupPostTeardownEvidence(
  runtime: WorkspaceCleanupTerminalRuntime,
  overview: Pick<WorkspaceOverviewPart, 'getWorktreePs'>,
  worktreeId: string,
  extraPaths?: readonly string[]
): Promise<WorkspaceCleanupRemovalEvidence | null> {
  const provider = runtime.parts.host.getLocalProvider()
  if (!provider) {
    return null
  }
  let ptyIds: Map<string, string | null>
  try {
    ptyIds = await listWorktreePtyIds(runtime, provider, worktreeId, extraPaths)
  } catch {
    return null
  }
  const ps = await overview.getWorktreePs(undefined, true, false, worktreeId).catch((error) => {
    console.warn(
      '[workspace-cleanup] worktree.ps unreadable after teardown; keeping workspace',
      error
    )
    return null
  })
  const summary = ps?.worktrees.find(
    (row) => row.worktreeId === worktreeId && summaryHostId(row) === LOCAL_EXECUTION_HOST_ID
  )
  if (!summary) {
    return null
  }
  return {
    summary,
    terminalBlocker: ptyIds.size > 0 ? 'running-terminal' : null
  }
}
