import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  getAiVaultResumeWorkspacePath,
  resolveAiVaultResumeWindowsShell
} from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { isWslShellName } from '../../../../../../shared/shell/launch/local-windows-terminal-runtime'

export type AiVaultResumePlatformState = Parameters<typeof resolveWorktreeExecutionHostPlatform>[0]

/** The OS of the host that runs the resumed agent; null when an SSH or paired host has not reported it. */
export function getAiVaultResumePlatform(
  state: AiVaultResumePlatformState,
  worktreeId?: string | null
): NodeJS.Platform | null {
  const targetWorktreeId = worktreeId ?? state.activeWorktreeId
  const executionHost = parseExecutionHostId(getExecutionHostIdForWorktree(state, targetWorktreeId))
  if (executionHost?.kind === 'ssh' || executionHost?.kind === 'runtime') {
    if (!targetWorktreeId) {
      return null
    }
    const fact = resolveWorktreeExecutionHostPlatform(
      state,
      readRuntimeStatuses(),
      targetWorktreeId,
      getAiVaultResumeWorkspacePath(state, targetWorktreeId)
    )
    return fact.kind === 'known' ? fact.platform : null
  }

  const projectRuntime = getLocalProjectExecutionRuntimeContext(state, worktreeId, CLIENT_PLATFORM)
  if (projectRuntime?.status === 'repair-required') {
    return projectRuntime.repair.preferredRuntime.kind === 'wsl' ? 'linux' : CLIENT_PLATFORM
  }
  if (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl') {
    return 'linux'
  }

  const workspacePath = getAiVaultResumeWorkspacePath(state, targetWorktreeId)
  if (workspacePath && parseWslUncPath(workspacePath)) {
    return 'linux'
  }
  // A Windows folder whose tabs open wsl.exe runs the agent in Linux, so its transcript path and
  // homes need their Linux spellings, like a WSL project's.
  return CLIENT_PLATFORM === 'win32' &&
    isWslShellName(
      resolveAiVaultResumeWindowsShell({
        state,
        worktreeId: targetWorktreeId,
        projectRuntime,
        workspacePath
      }) ?? undefined
    )
    ? 'linux'
    : CLIENT_PLATFORM
}
