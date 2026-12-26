import {
  withoutReservedAgentCreateFields,
  type AgentLaunchModeReceipt
} from '#shared/agent-launch/contracts/agent-launch-intent'
import { createLaunchPromptInputs } from './agent-launch-legacy-host'
import { terminalLaunchInputs } from './agent-launch-surface-factories'
import { randomUUID } from 'node:crypto'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeMobileSessionTabsResult } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AgentLaunchExecution } from './agent-launch-execution'
import type { AgentLaunchWorkspaceFactory } from './agent-launch-surface-factories'

export type InitialSurfaceLaunch = NonNullable<
  RuntimeMobileSessionTabsResult['initialSurfaceLaunch']
>

type AgentLaunchRuntimeOwner = Pick<
  AgentLaunchExecution['runtime'],
  'getStructuredAgentSessionCreateSupport'
>

const liveLaunches = new WeakMap<AgentLaunchRuntimeOwner, Map<string, InitialSurfaceLaunch>>()

export function beginCreatedWorkspaceLaunch(
  runtime: AgentLaunchRuntimeOwner,
  agent: TuiAgent
): {
  onWorkspaceCreated: (worktreeId: string) => void
  createdWorktreeId: () => string | undefined
  release: () => void
} {
  const launch: InitialSurfaceLaunch = { launchId: randomUUID(), agent }
  let worktreeId: string | undefined
  return {
    onWorkspaceCreated: (createdId) => {
      worktreeId = createdId
      let byWorktree = liveLaunches.get(runtime)
      if (!byWorktree) {
        byWorktree = new Map()
        liveLaunches.set(runtime, byWorktree)
      }
      byWorktree.set(createdId, launch)
    },
    createdWorktreeId: () => worktreeId,
    release: () => {
      if (!worktreeId) {
        return
      }
      const byWorktree = liveLaunches.get(runtime)
      if (byWorktree?.get(worktreeId) !== launch) {
        return
      }
      byWorktree.delete(worktreeId)
      if (byWorktree.size === 0) {
        liveLaunches.delete(runtime)
      }
    }
  }
}

export function readCreatedWorkspaceLaunch(
  runtime: AgentLaunchRuntimeOwner,
  worktreeId: string
): InitialSurfaceLaunch | undefined {
  return liveLaunches.get(runtime)?.get(worktreeId)
}

export async function recoverCreatedWorkspace(
  workspaces: AgentLaunchWorkspaceFactory | undefined,
  worktreeId: string
): Promise<void> {
  try {
    await workspaces?.createRecoveryShell?.(worktreeId)
  } catch (error) {
    console.warn('[agent-launch] Failed to create a recovery shell:', error)
  }
}

export async function resolveWorkspace(
  execution: AgentLaunchExecution,
  preflight: AgentLaunchModeReceipt,
  onWorkspaceCreated?: (worktreeId: string) => void
): Promise<Awaited<ReturnType<AgentLaunchWorkspaceFactory['createWorktree']>>> {
  const { intent } = execution
  if (intent.target.kind === 'existing') {
    const { worktree: worktreeId, connectionId, workspacePath } = intent.target
    return { worktreeId, connectionId, workspacePath, startupTerminalHandle: undefined }
  }
  const workspaces = execution.workspaces
  if (!workspaces) {
    throw new Error('agent_launch_workspace_factory_required')
  }
  execution.onStage?.('worktree_create')
  const createWorkspace =
    intent.target.kind === 'create-folder-workspace'
      ? workspaces.createFolderWorkspace?.bind(workspaces)
      : workspaces.createWorktree.bind(workspaces)
  if (!createWorkspace) {
    throw new Error('agent_launch_workspace_factory_required')
  }
  const created = await createWorkspace({
    // Reserved fields must come from the launch intent, not a stale create payload.
    create: withoutReservedAgentCreateFields(intent.target.create),
    ...(onWorkspaceCreated ? { onWorkspaceCreated } : {}),
    ...(preflight.mode === 'structured' ? { promisedAgentChat: true } : {}),
    startupAgent: preflight.mode === 'structured' ? undefined : intent.agent,
    ...createLaunchPromptInputs(execution, preflight.mode),
    ...(preflight.mode === 'structured' ? {} : terminalLaunchInputs(intent))
  })
  // Without a startup terminal, no command carried the prompt; delivery is still owed.
  const { promptRodeLaunchCommand, ...rest } = created
  return rest.startupTerminalHandle && promptRodeLaunchCommand
    ? { ...rest, promptRodeLaunchCommand: true }
    : rest
}
