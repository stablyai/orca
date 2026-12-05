import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'

/** Hosts whose models New workspace can list and whose create accepts the picks: this computer and
 *  paired servers advertising worktree create agent options (excluding folder groups and SSH). */
export function newWorkspaceAgentSetupHost(
  executionHostId: string | undefined,
  hostCapabilities?: readonly string[] | null,
  isFolderWorkspaceTarget = false
): boolean {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind === 'local') {
    return true
  }
  return (
    host?.kind === 'runtime' &&
    !isUnresolvedOwnerHostId(executionHostId) &&
    !isFolderWorkspaceTarget &&
    hostCapabilities?.includes(WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY) === true
  )
}

export function newWorkspaceAgentSetupDisabled(
  observation: {
    model: NewTabAgentMenuModel
    hostCapabilities?: readonly string[] | null
  },
  isFolderWorkspaceTarget = false
): boolean {
  return (
    observation.model.state !== 'settled' ||
    !newWorkspaceAgentSetupHost(
      observation.model.pickerContext?.executionHostId,
      observation.hostCapabilities,
      isFolderWorkspaceTarget
    )
  )
}
