import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { getProjectRuntimeFolder } from '@/runtime/hosts/wsl/local-project-runtime-workspace'
import { findLocalFolderWorkspaceRuntimeRepo } from '../../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { resolveConfiguredWindowsShell } from '#shared/shell/launch/local-windows-terminal-runtime'
import {
  getRemoteConnectionIdForWorktree,
  isWindowsRendererRuntime,
  resolveCreatedTabShellOverride,
  worktreeUsesWslPath
} from './terminal-workspace-routing'
import type { AppState } from '../../../types'
import type { TerminalActions } from '../../terminal-actions'
import type { TerminalCreationExecutionFacts } from '../../terminal-contracts'

function isFreshInteractiveTerminal(options: Parameters<TerminalActions['createTab']>[3]): boolean {
  const startup = options?.pendingStartup
  return (
    !options?.initialPtyId &&
    !options?.launchAgent &&
    !options?.agentLaunchPane &&
    !startup?.command &&
    !startup?.launchAgent &&
    !startup?.agentLaunch &&
    !startup?.freshAgentLaunch &&
    !startup?.resumeProviderSession
  )
}

export function resolveTerminalCreatedShell(
  s: AppState,
  worktreeId: string,
  shellOverride: string | undefined,
  options: Parameters<TerminalActions['createTab']>[3],
  facts: TerminalCreationExecutionFacts | undefined
) {
  const folder = getProjectRuntimeFolder(s, worktreeId, facts?.hostId)
  const selectedFolder = folder
    ? {
        ...folder.workspace,
        executionHostId: folder.hostId,
        connectionId: folder.connectionId
      }
    : undefined
  const runtimeRepo =
    selectedFolder && findLocalFolderWorkspaceRuntimeRepo(s, selectedFolder.id, selectedFolder)
  const runtimeWorktree =
    selectedFolder && runtimeRepo
      ? { ...folderWorkspaceToWorktree(selectedFolder), repoId: runtimeRepo.id }
      : undefined
  const remoteConnectionId = facts
    ? facts.connectionId
    : folder
      ? folder.connectionId
      : getRemoteConnectionIdForWorktree(s, worktreeId)
  const isRemoteWorktree = facts?.isRemote ?? Boolean(remoteConnectionId)
  const isWslWorktree =
    facts?.isWsl ??
    (folder ? isWslUncPath(folder.workspace.folderPath) : worktreeUsesWslPath(s, worktreeId))
  const projectRuntime = facts
    ? facts.projectRuntime
    : isRemoteWorktree || options?.forceHostRuntime
      ? undefined
      : getLocalProjectExecutionRuntimeContext(
          s,
          worktreeId,
          undefined,
          {},
          runtimeWorktree && runtimeRepo
            ? { worktree: runtimeWorktree, repo: runtimeRepo }
            : undefined
        )
  const useHostDefault =
    s.settings?.terminalWindowsUseCustomShell &&
    isWindowsRendererRuntime() &&
    !isRemoteWorktree &&
    !isWslWorktree &&
    !shellOverride &&
    isFreshInteractiveTerminal(options) &&
    projectRuntime?.status !== 'repair-required' &&
    projectRuntime?.runtime.kind !== 'wsl'
  if (useHostDefault) {
    return { folder, createdShellOverride: undefined }
  }

  const createdShellOverride = resolveCreatedTabShellOverride(
    shellOverride,
    resolveConfiguredWindowsShell(s.settings ?? undefined),
    // Why: SSH PTYs ignore local Windows shell selection; a local shell icon would mislabel a remote terminal.
    isRemoteWorktree,
    facts
      ? facts.platform
      : remoteConnectionId
        ? ((s.sshConnectionStates.get(remoteConnectionId)
            ?.remotePlatform as NodeJS.Platform | null) ?? null)
        : null,
    // Why: new terminals enter the worktree's repo-scoped WSL distro even when the global Windows shell is PowerShell/cmd.exe.
    isWslWorktree,
    projectRuntime
  )
  return { folder, createdShellOverride }
}
