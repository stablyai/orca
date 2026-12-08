import {
  agentPickerLaunchInputs,
  agentPickerFreshLaunchInputs,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'

/** Whether Create worktree can honor full agent setup options (model, effort, permissions, args) on the target host. */
export function composerAgentSetupAvailable(args: {
  executionHostId: string | null | undefined
  hostCapabilities: readonly string[] | null | undefined
  folderTarget: boolean
  hostOnline?: boolean
}): boolean {
  const host = parseExecutionHostId(args.executionHostId)
  if (!host) {
    return false
  }
  if (host.kind === 'local') {
    return true
  }
  if (args.folderTarget) {
    return false
  }
  if (host.kind === 'ssh') {
    return true
  }
  return (
    args.hostOnline !== false &&
    !isUnresolvedOwnerHostId(host.id) &&
    args.hostCapabilities?.includes(WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY) === true
  )
}

/** The workspace a composer's create would launch its agent in, before it exists. */
export function composerLaunchWorkspace(props: {
  repoId?: string | null
  selectedRepoIsGit?: boolean
  selectedRepoExecutionHostId?: string | null
}): ProspectiveWorkspace {
  return {
    kind: props.selectedRepoIsGit === false ? 'folder' : 'git-worktree',
    ...(props.repoId ? { repoId: props.repoId } : {}),
    ...(props.selectedRepoExecutionHostId
      ? { executionHostId: props.selectedRepoExecutionHostId }
      : {})
  }
}

export function quickWorkspacePickerInputs(
  draft: AgentPickerDraft | undefined,
  entry: AgentPickerEntry | undefined,
  executionHostId: ExecutionHostId | undefined
) {
  if (!draft) {
    return {}
  }
  const legacyDraft =
    draft.surface === 'terminal' && draft.arguments === undefined && entry && !entry.defaultsPending
      ? { ...draft, arguments: entry.arguments ?? null }
      : draft
  return {
    launchInputs: agentPickerFreshLaunchInputs(
      draft,
      { surface: draft.surface, executionHostId },
      entry
    ),
    legacyLaunchInputs: agentPickerLaunchInputs(legacyDraft, entry)
  }
}
