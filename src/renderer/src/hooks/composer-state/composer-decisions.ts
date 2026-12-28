import { getLinkedWorkItemWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { shouldApplyWorkspaceSourceAutoName } from '../../../../shared/new-workspace/workspace-source'
import { resolveGitHubWorkItemIdentity } from '../../../../shared/new-workspace/github-work-item-identity'
import { isWorkspaceLinkedItemSourceContextMatch } from '../../../../shared/workspace-attachments/workspace-linked-item-source-context'
import {
  getGitHubLinkedWorkItemIdentity,
  type SmartGitHubPrStartPointSelection,
  type SmartGitLabMrStartPointSelection
} from './linked-work-items/source-selection-decisions'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'

import type { JiraIssueKeyCasing } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'

import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'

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
  initialName,
  initialLinkedWorkItem,
  jiraIssueKeyCasing
}: {
  initialName: string
  initialLinkedWorkItem?: LinkedWorkItemSummary | null
  jiraIssueKeyCasing?: JiraIssueKeyCasing
}): string {
  // Why: a prefilled name counts as user input unless it exactly matches the linked-item seed Orca generated.
  const seedName = getLinkedWorkItemSeedName(initialLinkedWorkItem, jiraIssueKeyCasing)
  return initialName && seedName && initialName === seedName ? initialName : ''
}

type InitialWorkspaceRunSeedInput = {
  initialWorkspaceTarget?: WorkspaceCreationTargetHint | null
  initialTaskSourceContext?: Pick<
    TaskSourceContext,
    'projectId' | 'hostId' | 'projectHostSetupId'
  > | null
}

export function resolveInitialWorkspaceRunSeed({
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
    projectId: initialRunTarget?.projectId ?? null,
    hostId: normalizeExecutionHostId(initialRunTarget?.hostId),
    projectHostSetupId: initialRunTarget?.projectHostSetupId ?? null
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

/** An opened form's MR link, unless its base was picked by hand instead. */
export function getInitialGitLabMrStartPointSelection({
  linkedWorkItem,
  repoId,
  baseWasPicked,
  mustResolve
}: {
  linkedWorkItem: LinkedWorkItemSummary | null | undefined
  repoId: string | null | undefined
  baseWasPicked: boolean
  mustResolve: boolean
}): SmartGitLabMrStartPointSelection | null {
  return linkedWorkItem?.type === 'mr' && repoId && !baseWasPicked
    ? { kind: 'gitlab-mr', repoId, item: { number: linkedWorkItem.number }, mustResolve }
    : null
}

/** The same review on another project copy, without what its lookup found on the previous one. */
export function retargetReviewStartPointSelection(
  selection: SmartGitHubPrStartPointSelection | SmartGitLabMrStartPointSelection,
  repoId: string,
  hadStartPoint: boolean
): SmartGitHubPrStartPointSelection | SmartGitLabMrStartPointSelection {
  return selection.kind === 'github-pr'
    ? { kind: selection.kind, repoId, item: selection.item }
    : {
        kind: selection.kind,
        repoId,
        item: selection.item,
        mustResolve: selection.mustResolve || hadStartPoint || selection.pending !== undefined
      }
}

export function getMatchingLinkedTaskSourceContext(
  item: LinkedWorkItemSummary | null | undefined,
  context: TaskSourceContext | null | undefined
): TaskSourceContext | null {
  return isWorkspaceLinkedItemSourceContextMatch(item, context) ? (context ?? null) : null
}
