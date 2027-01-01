import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import {
  AGENT_COPY_DISABLED_MESSAGE,
  agentCopyIdFromLaunchOptions,
  findAgentCopy,
  applyAgentCopyFromOptions
} from '#shared/agent-launch/catalog/agent-copies'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { repoIsRemote } from '#shared/agent-launch/startup/agent-launch-remote'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { FolderWorkspaceCreateRefusedError } from '../../../project-groups/folder-workspace-create-refusal'
import { isWslHostOrcadProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  resolveWslHostAgentLaunchInputsAsync,
  WslHostWindowsOnlyAgentError
} from '../../terminal/launch/wsl-host-agent-terminal-launch'
import { resolveWorktreeStartupDraftAgent } from '../startup/runtime-worktree-agent-startup'
import type { RuntimeGroupFolderCreateInput } from './runtime-group-folder-setup'

/** A group folder's agent starts after its row is stored, so refuse it before. */
export async function refuseGroupFolderWindowsOnlyAgent(
  input: RuntimeGroupFolderCreateInput,
  group: ProjectGroup,
  folderPath: string,
  settings: ReturnType<RuntimeStore['getSettings']>
): Promise<void> {
  const id = agentCopyIdFromLaunchOptions(
    input.startupSessionOptions,
    input.startupLaunchPreferences
  )
  if (id && findAgentCopy(settings, id)?.disabled) {
    throw new FolderWorkspaceCreateRefusedError(AGENT_COPY_DISABLED_MESSAGE)
  }
  // An agent disabled on this host never starts.
  const hostStartsAgent =
    !input.startupCommand &&
    (!input.rendererOwnsSetup || input.agentLaunchMode === 'structured') &&
    (!input.startupAgent || isTuiAgentEnabled(input.startupAgent, settings.disabledTuiAgents))
  if (
    !hostStartsAgent ||
    !(input.startupAgent || input.startupDraft) ||
    !(await isWslHostOrcadProcessAsync())
  ) {
    return
  }
  const repo = projectGroupHookOwner(group) ?? {
    path: folderPath,
    connectionId: input.connectionId ?? group.connectionId,
    executionHostId: normalizeExecutionHostId(group.executionHostId)
  }
  const agent = input.startupDraft
    ? await resolveWorktreeStartupDraftAgent({
        repo,
        settings,
        requestedAgent: input.startupAgent ?? input.createdWithAgent
      })
    : input.startupAgent
  if (!agent || repoIsRemote(repo)) {
    return
  }
  const launchSettings = applyAgentCopyFromOptions(
    agent,
    settings,
    input.startupSessionOptions ?? input.startupLaunchPreferences
  )
  try {
    await resolveWslHostAgentLaunchInputsAsync({
      agent,
      cmdOverrides: launchSettings.agentCmdOverrides ?? {},
      platform: process.platform
    })
  } catch (error) {
    throw error instanceof WslHostWindowsOnlyAgentError
      ? new FolderWorkspaceCreateRefusedError(error.message)
      : error
  }
}
