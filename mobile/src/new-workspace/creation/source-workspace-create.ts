import type { TaskRepo } from '../../../../src/shared/work-items/task-repo-selection'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchPrompt } from '../../../../src/shared/agent-launch/contracts/agent-launch-intent'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  resolveComposerMrBase,
  resolveComposerPrBase
} from '../source-selection/composer-source-base-resolve'
import { getBaseResolveError } from '../source-selection/composer-source-copy'
import type { MobileComposerCreateSelection } from '../source-selection/mobile-composer-source-types'
import { resolveWorkspaceCreateName } from '../../../../src/shared/workspace/naming/workspace-name'
import type { JiraIssueKeyCasing } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { WorkspaceAgentChoice } from './workspace-agent-selection'
import { toTaskItem } from '../source-selection/composer-work-item-task'
import {
  type RepoChoices,
  startupAgentCreateFields,
  buildTaskWorkspaceCreateParams,
  type WorkspaceCreateParams
} from './workspace-create-params'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../src/shared/worktree/create-types'
import {
  createWorktreeWithNameRetry,
  type WorktreeCreateParent,
  type WorktreeCreateResult
} from './worktree-create-retry'
import type { WorktreeCreateAgentLaunch } from '../../session/agent-launch/agent-launch-request'
import { seedLauncherChatDraft } from './seed-launcher-chat-draft'
import type { WorktreeCreateIdempotencyProbe } from './worktree-create-idempotency-policy'
import { getClientWorktreeCreateCandidate } from '../../../../src/shared/new-workspace/worktree-create-retry-policy'
import type { SetupHooksCreateSource } from '../../../../src/shared/worktree/setup-hooks-create-source'

// Host resolution applies agent permission flags and shell quoting.
export type WorkspaceCreateAgentBundle = {
  choice: WorkspaceAgentChoice
}

export type CreateWorkspaceFromComposerArgs = {
  client: RpcClient
  hostId?: string
  selection: MobileComposerCreateSelection
  targetRepo: TaskRepo
  setupDecision: WorkspaceCreateSetupDecision
  approvedSetupHash?: string
  agent: WorkspaceCreateAgentBundle
  workspaceName: string | undefined
  nameIsAutoManaged?: boolean
  jiraIssueKeyCasing?: JiraIssueKeyCasing
  note: string | undefined
  /** The agent's first message; a linked item's URL goes with it. */
  prompt?: string
  sessionOptions?: WorktreeCreateAgentLaunch['sessionOptions']
  nativeChatDefault?: boolean
  worktreeCreateIdempotency: WorktreeCreateIdempotencyProbe
  agentLaunchSupported: WorktreeCreateAgentLaunch['supported']
  branchIntentSupported?: boolean | Promise<boolean>
  repoChoices?: RepoChoices
  parent?: WorktreeCreateParent
}

export async function createWorkspaceFromComposerSource(
  args: CreateWorkspaceFromComposerArgs
): Promise<WorktreeCreateResult> {
  if (args.selection.kind === 'branch') {
    return createBranchWorkspace({ ...args, selection: args.selection })
  }
  if (args.selection.kind === 'new-branch') {
    return createNewBranchWorkspace({ ...args, selection: args.selection })
  }
  return createWorkItemWorkspace({ ...args, selection: args.selection })
}

/** Reuse select-time PR/MR base resolution; resolve again only when a linked item lacks it. */
export async function resolveComposerSelectionBase<Selection extends MobileComposerCreateSelection>(
  client: RpcClient,
  selection: Selection,
  targetRepoId: string
): Promise<Selection> {
  if (selection.kind !== 'work-item' || selection.baseBranch) {
    return selection
  }
  const item = selection.item
  if (item.provider === 'linear' || (item.type !== 'pr' && item.type !== 'mr')) {
    return selection
  }
  const repoId = item.repoId ?? targetRepoId
  const resolved = await (
    item.type === 'pr'
      ? resolveComposerPrBase({ client, repoId, prNumber: item.number })
      : resolveComposerMrBase({ client, repoId, mrIid: item.number })
  ).catch((error: unknown) => {
    // Why: like Tasks, a failed PR/MR lookup blocks the create instead of using the default branch.
    // Rewrap so the submit's isRpcDeliveryUnknown check does not read a lookup timeout as a possible create.
    throw new Error(getBaseResolveError(error))
  })
  return {
    ...selection,
    baseBranch: resolved.baseBranch,
    compareBaseRef: resolved.compareBaseRef,
    pushTarget: resolved.pushTarget,
    branchNameOverride: resolved.branchNameOverride ?? selection.branchNameOverride
  }
}

/** The repo the create lands in: a GitHub or GitLab item keeps its own repo when another is selected. */
export function composerCreateRepoId(
  selection: MobileComposerCreateSelection | null | undefined,
  selectedRepoId: string
): string {
  return selection?.kind === 'work-item' &&
    (selection.item.provider === 'github' || selection.item.provider === 'gitlab')
    ? (selection.item.repoId ?? selectedRepoId)
    : selectedRepoId
}

/** The ref the create checks out, so its setup prompt shows that ref's orca.yaml. */
export function composerSetupHooksCreateSource(
  selection: MobileComposerCreateSelection
): SetupHooksCreateSource {
  switch (selection.kind) {
    case 'branch':
      return selection.reuse
        ? { kind: 'branch', ref: selection.localBranchName, baseBranch: selection.refName }
        : { kind: 'base', baseBranch: selection.baseBranch }
    case 'work-item':
      return { kind: 'base', baseBranch: selection.baseBranch }
    case 'new-branch':
      return { kind: 'base' }
  }
}

function resolveComposerAgentLaunch(
  agentId: TuiAgent | undefined,
  args: Pick<
    CreateWorkspaceFromComposerArgs,
    'agentLaunchSupported' | 'sessionOptions' | 'nativeChatDefault'
  >,
  prompt?: AgentLaunchPrompt
): WorktreeCreateAgentLaunch | undefined {
  return agentId
    ? {
        agent: agentId,
        supported: args.agentLaunchSupported,
        ...(prompt ? { prompt } : {}),
        ...(args.sessionOptions ? { sessionOptions: args.sessionOptions } : {}),
        nativeChatDefault: args.nativeChatDefault
      }
    : undefined
}

function taskPrompt(prompt: string | undefined, sourceUrl = ''): AgentLaunchPrompt | undefined {
  if (!prompt) {
    return sourceUrl ? { text: sourceUrl, delivery: 'draft' } : undefined
  }
  const namesSource = !sourceUrl || prompt.includes(sourceUrl)
  return { text: namesSource ? prompt : `${prompt}\n\n${sourceUrl}`, delivery: 'submit' }
}

async function createWorkItemWorkspace(
  args: CreateWorkspaceFromComposerArgs & {
    selection: Extract<MobileComposerCreateSelection, { kind: 'work-item' }>
  }
): Promise<WorktreeCreateResult> {
  // The caller resolved the start point before showing its setup; creating from another could run unseen setup.
  const { client, selection, targetRepo, setupDecision, agent, workspaceName, note } = args
  const taskItem = toTaskItem(selection.item, targetRepo.id)
  const { baseBranch, compareBaseRef, pushTarget, branchNameOverride } = selection
  const createdWithAgentId = agent.choice === 'blank' ? undefined : agent.choice
  const draftUrl = taskItem.source.url?.trim() ?? ''
  const agentLaunch = resolveComposerAgentLaunch(
    createdWithAgentId,
    args,
    taskPrompt(args.prompt, draftUrl)
  )
  const params = buildTaskWorkspaceCreateParams({
    item: taskItem,
    targetRepo,
    setupDecision,
    agent: agent.choice,
    workspaceName,
    note,
    baseBranch,
    compareBaseRef,
    branchNameOverride,
    pushTarget,
    nameIsAutoManaged: args.nameIsAutoManaged,
    jiraIssueKeyCasing: args.jiraIssueKeyCasing
  })
  // Reuse the computed name for collision suffixes, matching blank-workspace creation.
  const result = await createWorktreeWithNameRetry({
    repoChoices: args.repoChoices,
    parent: args.parent,
    approvedSetupHash: args.approvedSetupHash,
    client,
    baseName: String(params.name),
    worktreeCreateIdempotency: args.worktreeCreateIdempotency,
    ...(params.branchNameOverride ? { maxAttempts: 1 } : {}),
    ...(agentLaunch ? { agentLaunch } : {}),
    buildParams: (name) => ({ ...params, name })
  })
  if (!('error' in result) && result.structuredTabId && draftUrl && !args.prompt) {
    await seedLauncherChatDraft(args.hostId, result.worktreeId, result.structuredTabId, draftUrl)
  }
  return result
}

async function createBranchWorkspace(
  args: CreateWorkspaceFromComposerArgs & {
    selection: Extract<MobileComposerCreateSelection, { kind: 'branch' }>
  }
): Promise<WorktreeCreateResult> {
  const {
    client,
    selection,
    targetRepo: { id: targetRepoId },
    setupDecision,
    agent,
    workspaceName,
    nameIsAutoManaged,
    note
  } = args
  const createdWithAgentId = agent.choice === 'blank' ? undefined : agent.choice
  const agentLaunch = resolveComposerAgentLaunch(createdWithAgentId, args, taskPrompt(args.prompt))
  const manualDisplayName = nameIsAutoManaged === true ? undefined : workspaceName?.trim()
  const applyCommon = (params: WorkspaceCreateParams): WorkspaceCreateParams => {
    Object.assign(params, startupAgentCreateFields(createdWithAgentId))
    if (note?.trim()) {
      params.comment = note.trim()
    }
    return params
  }

  if (selection.reuse) {
    // A reused branch is fixed; display-name suffixes cannot resolve its collision, so fail before wasting retries.
    const baseName = resolveWorkspaceCreateName({
      draft: workspaceName,
      fallback: selection.localBranchName
    })
    return createWorktreeWithNameRetry({
      repoChoices: args.repoChoices,
      parent: args.parent,
      approvedSetupHash: args.approvedSetupHash,
      client,
      baseName,
      worktreeCreateIdempotency: args.worktreeCreateIdempotency,
      ...(agentLaunch ? { agentLaunch } : {}),
      maxAttempts: 1,
      branchIntentSupported: args.branchIntentSupported,
      buildParams: (name) =>
        applyCommon({
          repo: `id:${targetRepoId}`,
          name,
          ...(manualDisplayName
            ? { displayName: manualDisplayName, displayNameKind: 'user' as const }
            : {}),
          setupDecision,
          baseBranch: selection.refName,
          branchNameOverride: selection.localBranchName,
          branchIntent: 'open-existing-v2'
        })
    })
  }

  const baseName = resolveWorkspaceCreateName({
    draft: workspaceName,
    fallback: selection.branchNameOverride || selection.localBranchName
  })
  return createWorktreeWithNameRetry({
    repoChoices: args.repoChoices,
    parent: args.parent,
    approvedSetupHash: args.approvedSetupHash,
    client,
    baseName,
    worktreeCreateIdempotency: args.worktreeCreateIdempotency,
    branchIntentSupported: args.branchIntentSupported,
    ...(agentLaunch ? { agentLaunch } : {}),
    buildParams: (candidate, attempt) => {
      const params: WorkspaceCreateParams = {
        repo: `id:${targetRepoId}`,
        name: candidate,
        setupDecision,
        branchIntent: 'create-new',
        baseBranch: selection.baseBranch,
        ...(manualDisplayName
          ? { displayName: manualDisplayName, displayNameKind: 'user' as const }
          : {})
      }
      if (selection.branchNameOverride) {
        params.branchNameOverride = getClientWorktreeCreateCandidate(
          selection.branchNameOverride,
          attempt
        )
      }
      return applyCommon(params)
    }
  })
}

async function createNewBranchWorkspace(
  args: CreateWorkspaceFromComposerArgs & {
    selection: Extract<MobileComposerCreateSelection, { kind: 'new-branch' }>
  }
): Promise<WorktreeCreateResult> {
  const {
    client,
    selection,
    targetRepo: { id: targetRepoId },
    setupDecision,
    agent,
    workspaceName,
    nameIsAutoManaged,
    note
  } = args
  const createdWithAgentId = agent.choice === 'blank' ? undefined : agent.choice
  const agentLaunch = resolveComposerAgentLaunch(createdWithAgentId, args, taskPrompt(args.prompt))
  const manualDisplayName = nameIsAutoManaged === true ? undefined : workspaceName?.trim()
  // Preserve typed git branch names, including slashes; sanitize only the folder, and retry suffixes against the branch name.
  return createWorktreeWithNameRetry({
    repoChoices: args.repoChoices,
    parent: args.parent,
    approvedSetupHash: args.approvedSetupHash,
    client,
    baseName: selection.branchName,
    worktreeCreateIdempotency: args.worktreeCreateIdempotency,
    ...(agentLaunch ? { agentLaunch } : {}),
    buildParams: (candidate) => {
      const params: WorkspaceCreateParams = {
        repo: `id:${targetRepoId}`,
        name: candidate,
        setupDecision,
        branchNameOverride: candidate,
        ...(manualDisplayName
          ? { displayName: manualDisplayName, displayNameKind: 'user' as const }
          : {}),
        ...startupAgentCreateFields(createdWithAgentId)
      }
      if (note?.trim()) {
        params.comment = note.trim()
      }
      return params
    }
  })
}
