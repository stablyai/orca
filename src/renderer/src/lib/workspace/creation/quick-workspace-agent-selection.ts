import {
  agentPickerLaunchInputs,
  agentPickerFreshLaunchInputs,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { resolveQuickWorkspaceAgentSelection } from '#shared/agent-launch/catalog/quick-workspace-agent-selection'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { AGENT_COPY_OPTION_ID } from '../../../../../shared/agent-launch/catalog/agent-copies'
import type { AgentLaunchInputViews } from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'

type ComposerFolderTarget = 'project-group' | 'folder-repo' | null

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

/** Launch options for a custom ACP chat agent, which has no terminal launch profile. */
export function customAgentLaunchInputs(draft: AgentPickerDraft | undefined) {
  if (!draft) {
    return {}
  }
  const sessionOptions: Record<string, string> = {
    ...(draft.choices.model ? { model: draft.choices.model } : {}),
    ...draft.choices.options
  }
  if (Object.keys(sessionOptions).length === 0) {
    return {}
  }
  return {
    launchInputs: { chatSessionOptions: sessionOptions },
    legacyLaunchInputs: { sessionOptions }
  }
}

export function quickWorkspacePickerInputs(
  draft: AgentPickerDraft | undefined,
  entry: AgentPickerEntry | undefined,
  executionHostId: ExecutionHostId | undefined,
  copyId?: string | null,
  savedOptions?: Readonly<Record<string, string>>
) {
  if (!draft) {
    return {}
  }
  // The field shows the base agent's Arguments; unedited, a copy's own saved ones must apply instead.
  const legacyDraft =
    draft.surface === 'terminal' &&
    draft.arguments === undefined &&
    entry &&
    !entry.defaultsPending &&
    !copyId
      ? { ...draft, arguments: entry.arguments ?? null }
      : draft
  return {
    // A chat copy supplies its own defaults. The picker entry belongs to the base agent.
    launchInputs:
      copyId && draft.surface === 'chat'
        ? agentPickerLaunchInputs(draft, entry)
        : agentPickerFreshLaunchInputs(
            draft,
            { surface: draft.surface, executionHostId },
            entry,
            savedOptions
          ),
    legacyLaunchInputs: agentPickerLaunchInputs(legacyDraft, entry)
  }
}

/** The composer's launch inputs starting `copyId`, a named copy of the picked agent, on either surface. */
export function withQuickWorkspaceAgentCopy(
  inputs: ReturnType<typeof quickWorkspacePickerInputs>,
  copyId: string | null | undefined
): ReturnType<typeof quickWorkspacePickerInputs> {
  if (!copyId) {
    return inputs
  }
  const withCopy = (views: AgentLaunchInputViews | undefined): AgentLaunchInputViews => ({
    ...views,
    sessionOptions: { ...views?.sessionOptions, [AGENT_COPY_OPTION_ID]: copyId },
    chatSessionOptions: {
      ...(views?.chatSessionOptions ?? views?.sessionOptions),
      [AGENT_COPY_OPTION_ID]: copyId
    }
  })
  return {
    launchInputs: withCopy(inputs.launchInputs),
    legacyLaunchInputs: withCopy(inputs.legacyLaunchInputs)
  }
}

/** `quickWorkspacePickerInputs` for a launch that may run a named copy of the picked agent. */
export function quickWorkspaceCopyPickerInputs(
  draft: AgentPickerDraft | undefined,
  entry: AgentPickerEntry | undefined,
  executionHostId: ExecutionHostId | undefined,
  copyId: string | null | undefined
): ReturnType<typeof withQuickWorkspaceAgentCopy> {
  return withQuickWorkspaceAgentCopy(
    quickWorkspacePickerInputs(draft, entry, executionHostId, copyId),
    copyId
  )
}

/** The surface a composer pick sets. The draft's own surface is seeded from the base agent, so
 *  with a copy of the picked agent chosen only a surface the user named overrides the copy's; a
 *  pick that names none, such as a model edit, keeps the one already named (`copyOf.surface`). */
export function quickWorkspacePickSurface(
  picked: { agent: TuiAgent; draft?: AgentPickerDraft; surface?: AgentPickerSurface },
  copyOf: {
    agent: string | null
    copyId: string | null | undefined
    surface?: AgentPickerSurface
  }
): AgentPickerSurface | undefined {
  return copyOf.copyId && picked.agent === copyOf.agent
    ? (picked.surface ?? copyOf.surface)
    : picked.draft?.surface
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

/** Built-in agents follow TUI detection and preferences; a custom chat agent has neither, so its host's menu decides. */
export function resolveComposerQuickAgentSelection(args: {
  quickAgentOverride: string | null | undefined
  preferredQuickAgent: TuiAgent | null
  detectedAgentIds: Iterable<TuiAgent> | null
  offeredAgentIds: ReadonlySet<TuiAgent> | null
  /** Picked for this very target, so detection gaps must not swap it. */
  pickedForTarget: boolean
  customChatOffered: (agent: string) => boolean
  disabledTuiAgents?: Iterable<unknown> | null
  choicePending: (agent: TuiAgent) => boolean
}): string | null {
  const { quickAgentOverride, pickedForTarget, choicePending } = args
  if (typeof quickAgentOverride === 'string' && !isTuiAgent(quickAgentOverride)) {
    return pickedForTarget || args.customChatOffered(quickAgentOverride)
      ? quickAgentOverride
      : args.preferredQuickAgent
  }
  return resolveQuickWorkspaceAgentSelection({
    quickAgentOverride,
    preferredQuickAgent: args.preferredQuickAgent,
    detectedAgentIds: args.detectedAgentIds,
    offeredAgentIds: args.offeredAgentIds,
    keepUnavailableOverride:
      pickedForTarget || Boolean(quickAgentOverride && choicePending(quickAgentOverride)),
    disabledTuiAgents: args.disabledTuiAgents
  }).quickAgent
}
