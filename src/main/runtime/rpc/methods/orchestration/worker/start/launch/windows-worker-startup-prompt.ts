import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { executionRuntimePlatform } from '../../../../../../../../shared/agent-launch/startup/agent-launch-runtime'
import { agentPromptRidesLaunchCommand } from '../../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { getRepoSshConnectionId } from '../../../../../../../../shared/execution-host/execution-host'
import type { AgentLaunchProfileSettings } from '../../../../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  buildWindowsDispatchBriefPointerWithHint,
  resolveWindowsBriefPointerSandboxHint
} from '../../../../../../orchestration/workers/launch/windows-brief-pointer-sandbox-hint'
import {
  isWslShellName,
  resolveLocalWindowsTerminalRuntimeOptions
} from '../../../../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { parseWorkspaceKey } from '../../../../../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../../../../../shared/worktree/id'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { localOrchestrationCliCommand } from '../../../../../../orchestration/workers/launch/orchestration-cli-command'
import {
  agentLaunchProjectRuntime,
  newWorktreeLaunchScope
} from '../../../../../../terminal/launch/agent-launch-scope-runtime'
import type { WorkerWorktreeCreationTarget } from '../placement/worker-worktree-creation'

export async function resolveWorkerPlacementStartupPrompt(args: {
  runtime: Pick<OrcaRuntimeService, 'requireStore' | 'showManagedWorktree' | 'showRepo'>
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

/** Resolve the single-line brief pointer for fresh native-Windows terminal starts of argv/flag-capable agents. */
export async function resolveWindowsWorkerStartupPrompt(args: {
  runtime: Pick<OrcaRuntimeService, 'requireStore' | 'showManagedWorktree' | 'showRepo'>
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
    !agentPromptRidesLaunchCommand(args.agent)
  ) {
    return undefined
  }
  const targetSettings = await resolveNativeWindowsTerminalLaunchSettings({
    runtime: args.runtime,
    agent: args.agent,
    resolvedWorktree: args.resolvedWorktree,
    creationTarget: args.creationTarget,
    hostPlatform
  })
  if (!targetSettings) {
    return undefined
  }
  const cli = args.devMode ? 'orca-dev' : localOrchestrationCliCommand()
  const sandboxHint = resolveWindowsBriefPointerSandboxHint({
    agent: args.agent,
    settings: targetSettings
  })
  return buildWindowsDispatchBriefPointerWithHint(args.dispatchId, cli, sandboxHint)
}

async function resolveNativeWindowsTerminalLaunchSettings(args: {
  runtime: Pick<OrcaRuntimeService, 'requireStore' | 'showManagedWorktree' | 'showRepo'>
  agent: TuiAgent
  resolvedWorktree: { id: string; repoId: string } | undefined
  creationTarget: WorkerWorktreeCreationTarget | undefined
  hostPlatform: NodeJS.Platform
}): Promise<AgentLaunchProfileSettings | null> {
  let store: ReturnType<OrcaRuntimeService['requireStore']>
  try {
    store = args.runtime.requireStore()
  } catch {
    return null
  }
  const settings = store.getSettings()
  if (args.creationTarget) {
    try {
      const repo = await args.runtime.showRepo(args.creationTarget.repoSelector)
      const scope = newWorktreeLaunchScope(repo, settings)
      if (scope.connectionId) {
        return null
      }
      const projectRuntime = agentLaunchProjectRuntime(store, scope, args.agent)
      if (executionRuntimePlatform(projectRuntime, scope.path, args.hostPlatform) !== 'win32') {
        return null
      }
      const pty = resolveLocalWindowsTerminalRuntimeOptions({
        requestedShellOverride: undefined,
        settings,
        projectRuntime
      })
      return isWslShellName(pty.shellOverride) ? null : settings
    } catch {
      return null
    }
  }
  if (!args.resolvedWorktree) {
    return null
  }
  const parsedFolderKey = parseWorkspaceKey(args.resolvedWorktree.id)
  const folderWorkspace =
    parsedFolderKey?.type === 'folder'
      ? (store.getFolderWorkspace?.(parsedFolderKey.folderWorkspaceId) ?? null)
      : (store.getFolderWorkspace?.(args.resolvedWorktree.id) ?? null)
  const repo = store.getRepo?.(args.resolvedWorktree.repoId) ?? null
  const worktreePath =
    folderWorkspace?.folderPath ??
    splitWorktreeIdForFilesystem(args.resolvedWorktree.id)?.worktreePath ??
    (await args.runtime
      .showManagedWorktree?.(`id:${args.resolvedWorktree.id}`)
      .then((worktree) => worktree.path)
      .catch(() => undefined))
  const connectionId =
    folderWorkspace?.connectionId ?? (repo ? getRepoSshConnectionId(repo) : null) ?? null
  if (!worktreePath || connectionId) {
    return null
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
    return null
  }
  const pty = resolveLocalWindowsTerminalRuntimeOptions({
    requestedShellOverride: undefined,
    settings,
    projectRuntime
  })
  return isWslShellName(pty.shellOverride) ? null : settings
}
