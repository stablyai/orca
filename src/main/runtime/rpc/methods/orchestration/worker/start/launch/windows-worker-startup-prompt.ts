import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { executionRuntimePlatform } from '#shared/agent-launch/startup/agent-launch-runtime'
import { agentPromptRidesLaunchCommand } from '#shared/agent-launch/startup/tui-agent-startup'
import { getRepoSshConnectionId } from '#shared/execution-host/execution-host'
import { buildWindowsDispatchBriefPointer } from '#shared/orchestration/workers/dispatch-brief-pointer'
import {
  isWslShellName,
  resolveLocalWindowsTerminalRuntimeOptions
} from '#shared/shell/launch/local-windows-terminal-runtime'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RuntimeHostPart } from '../../../../../../construction/runtime-host-part'
import type { WorkspaceLookupsPart } from '../../../../../../workspaces/catalog/workspace-lookups-part'
import { localOrchestrationCliCommand } from '../../../../../../orchestration/workers/launch/orchestration-cli-command'
import {
  agentLaunchProjectRuntime,
  newWorktreeLaunchScope
} from '../../../../../../terminal/launch/agent-launch-scope-runtime'
import type { WorkerWorktreeCreationTarget } from '../placement/worker-worktree-creation'

type StartupPromptRuntime = Pick<OrcaRuntimeService, 'showRepo'> & {
  parts: {
    host: Pick<RuntimeHostPart, 'requireStore'>
    catalog: Pick<WorkspaceLookupsPart, 'showManagedWorktree'>
  }
}

export async function resolveWorkerPlacementStartupPrompt(args: {
  runtime: StartupPromptRuntime
  dispatchId: string
  agent: TuiAgent | undefined
  mode: AgentLaunchModeReceipt
  params: { terminal?: string; devMode?: boolean }
  followUp?: { retainedChat?: unknown }
  resolvedWorktree: { id: string; repoId: string } | undefined
  creationTarget: WorkerWorktreeCreationTarget | undefined
}): Promise<string | undefined> {
  return resolveWindowsWorkerStartupPrompt({
    runtime: args.runtime,
    dispatchId: args.dispatchId,
    agent: args.agent,
    mode: args.mode,
    reusesTerminal: Boolean(args.params.terminal),
    retainedChat: Boolean(args.followUp?.retainedChat),
    resolvedWorktree: args.resolvedWorktree,
    creationTarget: args.creationTarget,
    devMode: args.params.devMode
  })
}

/** Resolve the single-line brief pointer for fresh native-Windows terminal starts of argv/flag-capable agents other than Codex. */
export async function resolveWindowsWorkerStartupPrompt(args: {
  runtime: StartupPromptRuntime
  dispatchId: string
  agent: TuiAgent | undefined
  mode: AgentLaunchModeReceipt
  reusesTerminal: boolean
  retainedChat: boolean
  resolvedWorktree: { id: string; repoId: string } | undefined
  creationTarget: WorkerWorktreeCreationTarget | undefined
  devMode: boolean | undefined
  platform?: NodeJS.Platform
}): Promise<string | undefined> {
  const hostPlatform = args.platform ?? process.platform
  if (
    hostPlatform !== 'win32' ||
    args.mode.mode !== 'terminal' ||
    args.reusesTerminal ||
    args.retainedChat ||
    !args.agent ||
    !agentPromptRidesLaunchCommand(args.agent) ||
    // Why: Windows Codex reads a late reply to its startup color query as Esc, interrupting an argv-started turn.
    args.agent === 'codex'
  ) {
    return undefined
  }
  const isNativeWindows = await isNativeWindowsTerminalLaunchTarget({
    runtime: args.runtime,
    agent: args.agent,
    resolvedWorktree: args.resolvedWorktree,
    creationTarget: args.creationTarget,
    hostPlatform
  })
  if (!isNativeWindows) {
    return undefined
  }
  const cli = args.devMode ? 'orca-dev' : localOrchestrationCliCommand(hostPlatform)
  return buildWindowsDispatchBriefPointer(args.dispatchId, cli)
}

async function isNativeWindowsTerminalLaunchTarget(args: {
  runtime: StartupPromptRuntime
  agent: TuiAgent
  resolvedWorktree: { id: string; repoId: string } | undefined
  creationTarget: WorkerWorktreeCreationTarget | undefined
  hostPlatform: NodeJS.Platform
}): Promise<boolean> {
  let store: ReturnType<typeof args.runtime.parts.host.requireStore>
  try {
    store = args.runtime.parts.host.requireStore()
  } catch {
    return false
  }
  const settings = store.getSettings()
  if (args.creationTarget) {
    try {
      const repo = await args.runtime.showRepo(args.creationTarget.repoSelector)
      const scope = newWorktreeLaunchScope(repo, settings)
      if (scope.connectionId) {
        return false
      }
      const projectRuntime = agentLaunchProjectRuntime(store, scope, args.agent)
      if (executionRuntimePlatform(projectRuntime, scope.path, args.hostPlatform) !== 'win32') {
        return false
      }
      const pty = resolveLocalWindowsTerminalRuntimeOptions({
        requestedShellOverride: undefined,
        settings,
        projectRuntime
      })
      return !isWslShellName(pty.shellOverride)
    } catch {
      return false
    }
  }
  if (!args.resolvedWorktree) {
    return false
  }
  const parsedFolderKey = parseWorkspaceKey(args.resolvedWorktree.id)
  const folderWorkspace =
    parsedFolderKey?.type === 'folder'
      ? (store.getFolderWorkspace(parsedFolderKey.folderWorkspaceId) ?? null)
      : (store.getFolderWorkspace(args.resolvedWorktree.id) ?? null)
  const repo = store.getRepo(args.resolvedWorktree.repoId) ?? null
  const worktreePath =
    folderWorkspace?.folderPath ??
    splitWorktreeIdForFilesystem(args.resolvedWorktree.id)?.worktreePath ??
    (await args.runtime.parts.catalog
      .showManagedWorktree(`id:${args.resolvedWorktree.id}`)
      .then((worktree) => worktree.path)
      .catch(() => undefined))
  const connectionId =
    folderWorkspace?.connectionId ?? (repo ? getRepoSshConnectionId(repo) : null) ?? null
  if (!worktreePath || connectionId) {
    return false
  }
  const scope = {
    id: args.resolvedWorktree.id,
    path: worktreePath,
    connectionId: null,
    repo,
    folderWorkspace
  }
  const projectRuntime = agentLaunchProjectRuntime(store, scope, args.agent)
  if (executionRuntimePlatform(projectRuntime, worktreePath, args.hostPlatform) !== 'win32') {
    return false
  }
  const pty = resolveLocalWindowsTerminalRuntimeOptions({
    requestedShellOverride: undefined,
    settings,
    projectRuntime
  })
  return !isWslShellName(pty.shellOverride)
}
