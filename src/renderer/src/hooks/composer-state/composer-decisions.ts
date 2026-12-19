import { getLinkedWorkItemWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getWorkspaceSourceProvider,
  shouldApplyWorkspaceSourceAutoName
} from '../../../../shared/new-workspace/workspace-source'
import { resolveGitHubWorkItemIdentity } from '../../../../shared/new-workspace/github-work-item-identity'
import { isWorkspaceLinkedItemSourceContextMatch } from '../../../../shared/workspace-attachments/workspace-linked-item-source-context'
import {
  getGitHubLinkedWorkItemIdentity,
  type SmartGitHubPrStartPointSelection,
  type SmartGitLabMrStartPointSelection
} from './linked-work-items/source-selection-decisions'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'

import type { JiraIssueKeyCasing } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'

import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'

export type ComposerDecisions = {
  canResolveFolderSmartGitHubSubmit: (input: { hasFolderSourceRepos: boolean }) => boolean
  getInitialAutoManagedWorkspaceName: (input: {
    draftName?: string | null
    draftLinkedWorkItem?: LinkedWorkItemSummary | null
    initialName: string
    initialLinkedWorkItem?: LinkedWorkItemSummary | null
    jiraIssueKeyCasing?: JiraIssueKeyCasing
  }) => string
  getInitialGitHubPrStartPointSelection: (input: {
    item: GitHubWorkItem | null | undefined
    linkedWorkItem: LinkedWorkItemSummary | null | undefined
    repoId: string | null | undefined
  }) => SmartGitHubPrStartPointSelection | null
  getInitialGitLabMrStartPointSelection: (input: {
    item: GitLabWorkItem | null | undefined
    linkedWorkItem: LinkedWorkItemSummary | null | undefined
    repoId: string | null | undefined
  }) => SmartGitLabMrStartPointSelection | null
  getMatchingLinkedTaskSourceContext: (
    item: LinkedWorkItemSummary | null | undefined,
    context: TaskSourceContext | null | undefined
  ) => TaskSourceContext | null
  isExplicitWorkspaceNameInput: (input: {
    name: string
    lastAutoName: string
    lookupTextIsQuery?: boolean
  }) => boolean
  resolveInitialWorkspaceRunSeed: (input: InitialWorkspaceRunSeedInput) => {
    projectId: string | null
    hostId: ExecutionHostId | null
    projectHostSetupId: string | null
  }
  resolveSmartGitHubCreateNames: (input: {
    resolutionKind: 'metadata-only' | 'pr-start-point'
    smartWorkspaceName: string
    smartDisplayName: string | undefined
    fallbackWorkspaceName: string
    nameIsAutoManaged: boolean
  }) => { workspaceName: string; displayName: string | undefined }
  retargetGitHubPrStartPointSelection: (
    selection: SmartGitHubPrStartPointSelection | null,
    repoId: string
  ) => SmartGitHubPrStartPointSelection | null
  retargetReviewStartPointSelection: (
    selection: SmartGitHubPrStartPointSelection | SmartGitLabMrStartPointSelection | null,
    repoId: string
  ) => SmartGitHubPrStartPointSelection | SmartGitLabMrStartPointSelection | null
}

export function canResolveFolderSmartGitHubSubmit({
  hasFolderSourceRepos
}: {
  hasFolderSourceRepos: boolean
}): boolean {
  return hasFolderSourceRepos
}

export function isExplicitWorkspaceNameInput({
  name,
  lastAutoName,
  lookupTextIsQuery
}: {
  name: string
  lastAutoName: string
  lookupTextIsQuery?: boolean
}): boolean {
  // Why: a user-authored name must win over linked-item and first-message AI naming.
  return !shouldApplyWorkspaceSourceAutoName({ currentName: name, lastAutoName, lookupTextIsQuery })
}

export function resolveSmartGitHubCreateNames({
  resolutionKind,
  smartWorkspaceName,
  smartDisplayName,
  fallbackWorkspaceName,
  nameIsAutoManaged
}: {
  resolutionKind: 'metadata-only' | 'pr-start-point'
  smartWorkspaceName: string
  smartDisplayName: string | undefined
  fallbackWorkspaceName: string
  nameIsAutoManaged: boolean
}): { workspaceName: string; displayName: string | undefined } {
  if (resolutionKind === 'pr-start-point' && !nameIsAutoManaged && fallbackWorkspaceName) {
    return { workspaceName: fallbackWorkspaceName, displayName: undefined }
  }
  return { workspaceName: smartWorkspaceName, displayName: smartDisplayName }
}

function getLinkedWorkItemSeedName(
  item: LinkedWorkItemSummary | null | undefined,
  jiraIssueKeyCasing: JiraIssueKeyCasing | undefined
): string {
  if (!item) {
    return ''
  }
  return getLinkedWorkItemWorkspaceName(item, { jiraIssueKeyCasing }).seedName
}

export function getInitialAutoManagedWorkspaceName({
  draftName,
  draftLinkedWorkItem,
  initialName,
  initialLinkedWorkItem,
  jiraIssueKeyCasing
}: {
  draftName?: string | null
  draftLinkedWorkItem?: LinkedWorkItemSummary | null
  initialName: string
  initialLinkedWorkItem?: LinkedWorkItemSummary | null
  jiraIssueKeyCasing?: JiraIssueKeyCasing
}): string {
  // Why: a prefilled name counts as user input unless it exactly matches the linked-item seed Orca generated.
  const candidateName = draftName ?? initialName
  const seedName = getLinkedWorkItemSeedName(
    draftLinkedWorkItem ?? initialLinkedWorkItem,
    jiraIssueKeyCasing
  )
  return candidateName && seedName && candidateName === seedName ? candidateName : ''
}

export type InitialWorkspaceRunSeedInput = {
  draftProjectId?: string | null
  draftHostId?: string | null
  draftProjectHostSetupId?: string | null
  initialWorkspaceTarget?: WorkspaceCreationTargetHint | null
  initialTaskSourceContext?: Pick<
    TaskSourceContext,
    'projectId' | 'hostId' | 'projectHostSetupId'
  > | null
}

export function resolveInitialWorkspaceRunSeed({
  draftProjectId,
  draftHostId,
  draftProjectHostSetupId,
  initialWorkspaceTarget,
  initialTaskSourceContext
}: InitialWorkspaceRunSeedInput): {
  projectId: string | null
  hostId: ExecutionHostId | null
  projectHostSetupId: string | null
} {
  // Why: the linked provider account can belong to a different project or host than creation.
  const initialRunTarget = initialWorkspaceTarget ?? initialTaskSourceContext
  return {
    projectId: draftProjectId ?? initialRunTarget?.projectId ?? null,
    hostId: normalizeExecutionHostId(draftHostId ?? initialRunTarget?.hostId),
    projectHostSetupId: draftProjectHostSetupId ?? initialRunTarget?.projectHostSetupId ?? null
  }
}

export function getInitialGitHubPrStartPointSelection({
  item,
  linkedWorkItem,
  repoId
}: {
  item: GitHubWorkItem | null | undefined
  linkedWorkItem: LinkedWorkItemSummary | null | undefined
  repoId: string | null | undefined
}): SmartGitHubPrStartPointSelection | null {
  if (!item || !repoId) {
    return null
  }
  const itemIdentity = resolveGitHubWorkItemIdentity(item)
  const linkedIdentity = getGitHubLinkedWorkItemIdentity(linkedWorkItem)
  if (
    itemIdentity.type !== 'pr' ||
    linkedIdentity?.type !== 'pr' ||
    linkedIdentity.number !== itemIdentity.number
  ) {
    return null
  }
  return {
    kind: 'github-pr',
    repoId,
    item: { ...item, type: itemIdentity.type, number: itemIdentity.number }
  }
}

export function getInitialGitLabMrStartPointSelection({
  item,
  linkedWorkItem,
  repoId
}: {
  item: GitLabWorkItem | null | undefined
  linkedWorkItem: LinkedWorkItemSummary | null | undefined
  repoId: string | null | undefined
}): SmartGitLabMrStartPointSelection | null {
  if (
    !item ||
    !repoId ||
    item.type !== 'mr' ||
    linkedWorkItem?.type !== 'mr' ||
    getWorkspaceSourceProvider(linkedWorkItem) !== 'gitlab' ||
    linkedWorkItem.number !== item.number
  ) {
    return null
  }
  return { kind: 'gitlab-mr', repoId, item }
}

export function retargetGitHubPrStartPointSelection(
  selection: SmartGitHubPrStartPointSelection | null,
  repoId: string
): SmartGitHubPrStartPointSelection | null {
  return selection ? { kind: 'github-pr', repoId, item: selection.item } : null
}

export function retargetReviewStartPointSelection(
  selection: SmartGitHubPrStartPointSelection | SmartGitLabMrStartPointSelection | null,
  repoId: string
): SmartGitHubPrStartPointSelection | SmartGitLabMrStartPointSelection | null {
  if (!selection) {
    return null
  }
  return selection.kind === 'github-pr'
    ? { kind: 'github-pr', repoId, item: selection.item }
    : { kind: 'gitlab-mr', repoId, item: selection.item, retargeted: true }
}

export function getMatchingLinkedTaskSourceContext(
  item: LinkedWorkItemSummary | null | undefined,
  context: TaskSourceContext | null | undefined
): TaskSourceContext | null {
  return isWorkspaceLinkedItemSourceContextMatch(item, context) ? (context ?? null) : null
}
