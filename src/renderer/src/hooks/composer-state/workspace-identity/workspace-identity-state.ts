import type { ComposerGroups } from '../composer-groups'
import { resolveComposerAgentRows } from '../card-projection/composer-agent-rows-target'

import { useState, useMemo, useCallback, type SetStateAction } from 'react'
import type { CreateWorktreeArgs } from '../../../../../shared/worktree/create-types'
import {
  getWorkspaceSourceProvider,
  isGitLabIssueUrl
} from '../../../../../shared/new-workspace/workspace-source'
import {
  type SmartNameMode,
  isBlockingJiraUrlIntent
} from '../../../../../shared/new-workspace/smart-workspace-source-results'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { appStoreActions } from '@/store/actions'
import { useComposerBaseBranch } from '../workspace-start-point/parent-branch-start-point'
import { isListedParentWorkspace } from '../composer-choices'

export function useWorkspaceIdentityState(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'initialTargetState' | 'runtimeTargetSelection' | 'sourceContextState'
  >
) {
  const {
    initialBaseBranchStartPoint,
    initialChoices,
    initialParentWorktreeId,
    initialLinkedWorkItem,
    settings
  } = groups.composerTargetStore
  const { selectedRepoConnectionId, selectedRepoRuntimeEnvironmentId } =
    groups.runtimeTargetSelection
  const { initialLinearBranchName, linkedWorkItem, linkedWorkItemSeedIdentity, name } =
    groups.sourceContextState

  const [linkedIssue, setLinkedIssue] = useState<string>(() => {
    if (linkedWorkItemSeedIdentity?.type === 'issue') {
      return String(linkedWorkItemSeedIdentity.number)
    }
    if (
      initialLinkedWorkItem?.type === 'issue' &&
      getWorkspaceSourceProvider(initialLinkedWorkItem) === 'github'
    ) {
      return String(initialLinkedWorkItem.number)
    }
    return ''
  })

  const [linkedPR, setLinkedPR] = useState<number | null>(() => {
    if (linkedWorkItemSeedIdentity?.type === 'pr') {
      return linkedWorkItemSeedIdentity.number
    }
    if (linkedWorkItemSeedIdentity?.type === 'issue') {
      return null
    }
    return initialLinkedWorkItem?.type === 'pr' ? initialLinkedWorkItem.number : null
  })

  const [linkedGitLabIssue, setLinkedGitLabIssue] = useState<number | null>(() =>
    initialLinkedWorkItem?.type === 'issue' && isGitLabIssueUrl(initialLinkedWorkItem.url)
      ? initialLinkedWorkItem.number
      : null
  )

  const [linkedGitLabMR, setLinkedGitLabMR] = useState<number | null>(() =>
    initialLinkedWorkItem?.type === 'mr' ? initialLinkedWorkItem.number : null
  )

  const { baseBranch, setBaseBranch, parentBranchPrefill } = useComposerBaseBranch(groups)
  // Branch-as-name selections get source pills; checkout-base picks must not hide the typed name.
  const [baseBranchNamesWorkspace, setBaseBranchNamesWorkspace] = useState(
    !initialBaseBranchStartPoint
  )

  const [compareBaseRef, setCompareBaseRef] = useState<string | undefined>(
    initialChoices?.compareBaseRef
  )

  const [branchNameOverride, updateBranchNameOverride] = useState<string | undefined>(
    initialChoices ? initialChoices.branchNameOverride : initialLinearBranchName
  )
  const [branchIntent, setBranchIntent] = useState<CreateWorktreeArgs['branchIntent']>(
    initialChoices?.branchIntent
  )
  const setBranchNameOverride = useCallback((value: SetStateAction<string | undefined>) => {
    setBranchIntent(undefined)
    updateBranchNameOverride(value)
  }, [])

  const [chosenParentWorktreeId, setParentWorktreeId] = useState<string | null>(
    initialParentWorktreeId ?? null
  )
  const isParentListed = useAppStoreFieldsWhen(
    initialChoices !== undefined &&
      chosenParentWorktreeId !== null &&
      chosenParentWorktreeId === initialParentWorktreeId,
    ['worktreesByRepo'],
    (state) =>
      chosenParentWorktreeId !== null &&
      isListedParentWorkspace(selectWorktreesByRepo(state), chosenParentWorktreeId),
    true
  )
  const parentWorktreeId = isParentListed ? chosenParentWorktreeId : null

  const [branchNameOverridePreservesNameEdits, setBranchNameOverridePreservesNameEdits] = useState(
    initialChoices
      ? initialChoices.branchNameOverridePreservesNameEdits === true
      : Boolean(initialLinearBranchName)
  )

  const [smartNameMode, setSmartNameMode] = useState<SmartNameMode>('smart')
  // The name field starts over in its own mode, so a restored branch says it was picked from that list.
  const [initialBaseBranch] = useState(baseBranch)
  const branchListNamesBranch =
    smartNameMode === 'branches' ||
    (initialChoices?.namesBranch === true && baseBranch === initialBaseBranch)

  // Why: a pasted Jira URL is not a workspace name yet — block create until it resolves to an issue.
  const sourceIntentBlocksCreate = !linkedWorkItem && isBlockingJiraUrlIntent(smartNameMode, name)

  const [reuseEligibleBranch, setReuseEligibleBranch] = useState<string | null>(
    initialChoices?.reuseEligibleBranch ?? null
  )

  const [reuseSelectedBranch, setReuseSelectedBranch] = useState(
    initialChoices?.reuseSelectedBranch === true
  )

  const [pushTarget, setPushTarget] = useState<GitPushTarget | undefined>(
    initialChoices?.pushTarget
  )

  // Show invalidated checkout-source labels inline so repo-switch resets remain visible.
  const [startFromResetHint, setStartFromResetHint] = useState<string | null>(null)

  // Warn when fork PRs disable maintainer edits, before a rejected push surprises the user.
  const [forkPushWarning, setForkPushWarning] = useState<string | null>(
    initialChoices?.forkPushWarning ?? null
  )

  // The agent runs on the picker rows' host, so submit accepts exactly what those rows offer.
  const hostFacts = useAgentMenuLaunchFacts(
    resolveComposerAgentRows(groups)?.target.workspace ?? { kind: 'floating' }
  )
  const launchSettings = useHostAgentMenuSettings(hostFacts, settings, true, false).settings

  const disabledTuiAgentKey = (launchSettings?.disabledTuiAgents ?? []).join('\u0000')

  const disabledTuiAgents = useMemo<TuiAgent[]>(
    () => launchSettings?.disabledTuiAgents ?? [],
    // Why: settings IPC clones arrays, so key on the disabled-agent content, not the array ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [disabledTuiAgentKey]
  )

  // Host-owned repos must show their host’s installed agents rather than the client’s inventory.
  const runtimeEnvironmentId = selectedRepoRuntimeEnvironmentId?.trim() || null

  // Kept as-is: uploads fence on the worktree's real host, which for a server repo is its target.
  const connectionId = selectedRepoConnectionId

  // Server-owned connection IDs name the server’s SSH target; ask that server to probe agents.
  const isRemote = typeof connectionId === 'string' && !runtimeEnvironmentId

  const detectedAgentList = useAppStoreFields(
    ['remoteDetectedAgentIds', 'runtimeDetectedAgentIds', 'detectedAgentIds'],
    (s) => {
      if (isRemote) {
        return s.remoteDetectedAgentIds[connectionId] ?? null
      }
      if (runtimeEnvironmentId) {
        return s.runtimeDetectedAgentIds[runtimeEnvironmentId] ?? null
      }
      return s.detectedAgentIds
    }
  )

  const ensureDetectedAgents = appStoreActions.ensureDetectedAgents

  const ensureRemoteDetectedAgents = appStoreActions.ensureRemoteDetectedAgents

  const ensureRuntimeDetectedAgents = appStoreActions.ensureRuntimeDetectedAgents

  const detectedAgentIds = useMemo<Set<TuiAgent> | null>(
    () => (detectedAgentList ? new Set(detectedAgentList) : null),
    [detectedAgentList]
  )

  return {
    linkedIssue,
    setLinkedIssue,
    linkedPR,
    setLinkedPR,
    linkedGitLabIssue,
    setLinkedGitLabIssue,
    linkedGitLabMR,
    setLinkedGitLabMR,
    baseBranch,
    setBaseBranch,
    parentBranchPrefill,
    baseBranchNamesWorkspace,
    setBaseBranchNamesWorkspace,
    compareBaseRef,
    setCompareBaseRef,
    branchNameOverride,
    branchIntent,
    setBranchIntent,
    setBranchNameOverride,
    parentWorktreeId,
    chosenParentWorktreeId,
    setParentWorktreeId,
    branchNameOverridePreservesNameEdits,
    setBranchNameOverridePreservesNameEdits,
    smartNameMode,
    setSmartNameMode,
    branchListNamesBranch,
    sourceIntentBlocksCreate,
    reuseEligibleBranch,
    setReuseEligibleBranch,
    reuseSelectedBranch,
    setReuseSelectedBranch,
    pushTarget,
    setPushTarget,
    startFromResetHint,
    setStartFromResetHint,
    forkPushWarning,
    setForkPushWarning,
    disabledTuiAgents,
    connectionId,
    isRemote,
    runtimeEnvironmentId,
    ensureDetectedAgents,
    ensureRemoteDetectedAgents,
    ensureRuntimeDetectedAgents,
    detectedAgentIds
  }
}
