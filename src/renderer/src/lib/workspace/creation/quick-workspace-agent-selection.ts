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
import {
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'

export type ComposerFolderTarget = 'project-group' | 'folder-repo' | null

export function composerFolderTarget(
  isFolderWorkspaceTarget: boolean,
  workspaceKind: ProspectiveWorkspace['kind']
): ComposerFolderTarget {
  return isFolderWorkspaceTarget
    ? 'project-group'
    : workspaceKind === 'folder'
      ? 'folder-repo'
      : null
}

/** Whether Create workspace can honor full agent setup options (model, effort, permissions, args) composed on the target host. */
export function composerAgentSetupAvailable(args: {
  executionHostId: string | null | undefined
  hostCapabilities: readonly string[] | null | undefined
  folderTarget: ComposerFolderTarget
  hostOnline?: boolean
}): boolean {
  const host = parseExecutionHostId(args.executionHostId)
  if (!host) {
    return false
  }
  if (host.kind === 'local') {
    return true
  }
  if (host.kind === 'ssh') {
    return args.folderTarget === null
  }
  const requiredCapability =
    args.folderTarget === 'project-group'
      ? PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY
      : WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
  return (
    args.hostOnline !== false &&
    !isUnresolvedOwnerHostId(host.id) &&
    args.hostCapabilities?.includes(requiredCapability) === true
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

/** A pick taken along to another project on the same computer. Arguments copied into it were that project's. */
export function pickerDraftForOtherProject({
  agent,
  surface,
  choices,
  delegated
}: AgentPickerDraft): AgentPickerDraft {
  return { agent, surface, choices, delegated }
}

export function pickerInputsForOtherProject(
  inputs: ReturnType<typeof quickWorkspacePickerInputs>
): ReturnType<typeof quickWorkspacePickerInputs> {
  return Object.fromEntries(
    Object.entries(inputs).map(([key, { agentArgs: _otherProject, ...views }]) => [key, views])
  )
}
