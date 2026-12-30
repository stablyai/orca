import type { ComposerGroups } from '../composer-groups'
import { useCallback, useMemo } from 'react'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { JiraIssue } from '../../../../../shared/jira/jira-types'
import type { MatterIssue } from '#shared/matter/matter-types'
import {
  buildLinearWorkspaceSource as toLinearLinkedWorkItem,
  buildJiraWorkspaceSource,
  buildMatterWorkspaceSource,
  buildWorkspaceSourceSelection,
  shouldApplyWorkspaceSourceAutoName
} from '../../../../../shared/new-workspace/workspace-source'
import {
  getLinkedItemDisplayName,
  getSmartNameSelection as getFolderSmartNameSelection
} from '@/lib/workspace/creation/folder/folder-workspace-source-selection'
import { getLinearLinkedWorkItemBranchName } from '@/lib/work-items/linear/linear-linked-work-item'
import {
  getLinearIssueWorkspaceName,
  getLinkedWorkItemWorkspaceName
} from '../../../../../shared/workspace/naming/workspace-name'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type {
  JiraIssueSelectOptions,
  SmartWorkspaceNameSelection
} from '@/lib/workspace/creation/smart-workspace-name-field-model'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'

export function useIssueSourceActions(
  groups: Pick<
    ComposerGroups,
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
  >
) {
  const { isProjectGroupTarget } = groups.runtimeTargetSelection
  const { linkedWorkItem, name, setLinkedTaskSourceContext, setLinkedWorkItem, setName, setNote } =
    groups.sourceContextState
  const {
    baseBranch,
    baseBranchNamesWorkspace,
    setBaseBranch,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setCompareBaseRef,
    setForkPushWarning,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR,
    setPushTarget,
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setStartFromResetHint
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, lastAutoNameRef, lastAutoNoteRef, noteRef, smartSourceSelectionRef } =
    groups.asyncComposerState

  const handleSmartLinearIssueSelect = useCallback(
    (issue: LinearIssue): void => {
      smartSourceSelectionRef.current = null
      if (isProjectGroupTarget) {
        const linkedItem = toLinearLinkedWorkItem(issue)
        setLinkedIssue('')
        setLinkedPR(null)
        setLinkedGitLabIssue(null)
        setLinkedGitLabMR(null)
        setLinkedTaskSourceContext(null)
        setLinkedWorkItem(linkedItem)
        const suggestedName =
          getLinkedItemDisplayName(linkedItem) ?? getLinearIssueWorkspaceName(issue)
        if (
          shouldApplyWorkspaceSourceAutoName({
            currentName: name,
            lastAutoName: lastAutoNameRef.current,
            lookupTextIsQuery: !linkedWorkItem
          }) ||
          (!linkedWorkItem && name.trim().toLowerCase() === issue.identifier.toLowerCase())
        ) {
          setName(suggestedName)
          lastAutoNameRef.current = suggestedName
        }
        return
      }
      setLinkedIssue('')
      setLinkedPR(null)
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
      if (baseBranchNamesWorkspace) {
        setBaseBranch(undefined)
      }
      setCompareBaseRef(undefined)
      setPushTarget(undefined)
      setLinkedTaskSourceContext(null)
      const linkedLinearIssue = toLinearLinkedWorkItem(issue)
      setLinkedWorkItem(linkedLinearIssue)
      const suggestedName = getLinearIssueWorkspaceName(issue)
      // Treat typed Linear identifiers as lookup text too, rather than user-owned names.
      if (
        shouldApplyWorkspaceSourceAutoName({
          currentName: name,
          lastAutoName: lastAutoNameRef.current,
          lookupTextIsQuery: !linkedWorkItem
        }) ||
        (!linkedWorkItem && name.trim().toLowerCase() === issue.identifier.toLowerCase())
      ) {
        setName(suggestedName)
        lastAutoNameRef.current = suggestedName
      }
      const linearBranchName = getLinearLinkedWorkItemBranchName(linkedLinearIssue)
      setBranchNameOverride(linearBranchName)
      setBranchNameOverridePreservesNameEdits(Boolean(linearBranchName))
      setForkPushWarning(null)
      branchAutoNameRef.current = linearBranchName ?? ''
      // Source selection must not inject user instructions through note prefill; match GitHub behavior.
    },
    [
      isProjectGroupTarget,
      name,
      linkedWorkItem,
      baseBranchNamesWorkspace,
      branchAutoNameRef,
      lastAutoNameRef,
      setBaseBranch,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setForkPushWarning,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      setName,
      setPushTarget,
      smartSourceSelectionRef
    ]
  )

  const handleSmartJiraIssueSelect = useCallback(
    (
      issue: JiraIssue,
      sourceContext: TaskSourceContext,
      options?: JiraIssueSelectOptions
    ): void => {
      smartSourceSelectionRef.current = null
      const linkedItem: LinkedWorkItemSummary = buildJiraWorkspaceSource(issue)
      setLinkedIssue('')
      setLinkedPR(null)
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
      if (baseBranchNamesWorkspace) {
        setBaseBranch(undefined)
      }
      setCompareBaseRef(undefined)
      setPushTarget(undefined)
      // Any override here was typed in Advanced: the URL field only shows while no source is linked.
      if (!options?.automatic) {
        setBranchNameOverride(undefined)
        setBranchNameOverridePreservesNameEdits(false)
        branchAutoNameRef.current = ''
      }
      setForkPushWarning(null)
      setLinkedWorkItem(linkedItem)
      setLinkedTaskSourceContext(sourceContext)
      const suggestedName = getLinkedWorkItemWorkspaceName(
        linkedItem,
        getJiraIssueKeyCasingSeedOptions()
      ).seedName
      // Why: the Jira lookup is async, so a name the user typed while it resolved must survive.
      if (
        suggestedName &&
        shouldApplyWorkspaceSourceAutoName({
          currentName: name,
          lastAutoName: lastAutoNameRef.current,
          lookupTextIsQuery: !linkedWorkItem
        })
      ) {
        setName(suggestedName)
        lastAutoNameRef.current = suggestedName
      }
    },
    [
      name,
      linkedWorkItem,
      baseBranchNamesWorkspace,
      branchAutoNameRef,
      lastAutoNameRef,
      setBaseBranch,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setForkPushWarning,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      setName,
      setPushTarget,
      smartSourceSelectionRef
    ]
  )

  const handleSmartMatterIssueSelect = useCallback(
    (issue: MatterIssue): void => {
      smartSourceSelectionRef.current = null
      const linkedItem: LinkedWorkItemSummary = buildMatterWorkspaceSource(issue)
      setLinkedIssue('')
      setLinkedPR(null)
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
      if (baseBranchNamesWorkspace) {
        setBaseBranch(undefined)
      }
      setCompareBaseRef(undefined)
      setPushTarget(undefined)
      setBranchNameOverride(undefined)
      setBranchNameOverridePreservesNameEdits(false)
      branchAutoNameRef.current = ''
      setForkPushWarning(null)
      setLinkedWorkItem(linkedItem)
      setLinkedTaskSourceContext(
        normalizeTaskSourceContext({
          provider: 'matter',
          projectId: issue.projectId ?? 'matter',
          hostId: 'local',
          providerIdentity: {
            provider: 'matter',
            projectId: issue.projectId ?? null,
            workspaceId: issue.workspaceId || null
          }
        })
      )
      const suggestedName = getLinkedWorkItemWorkspaceName(linkedItem).seedName
      if (
        suggestedName &&
        shouldApplyWorkspaceSourceAutoName({
          currentName: name,
          lastAutoName: lastAutoNameRef.current,
          lookupTextIsQuery: !linkedWorkItem
        })
      ) {
        setName(suggestedName)
        lastAutoNameRef.current = suggestedName
      }
    },
    [
      name,
      linkedWorkItem,
      baseBranchNamesWorkspace,
      branchAutoNameRef,
      lastAutoNameRef,
      setBaseBranch,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setForkPushWarning,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      setName,
      setPushTarget,
      smartSourceSelectionRef
    ]
  )

  const handleClearSmartNameSelection = useCallback((): void => {
    smartSourceSelectionRef.current = null
    setLinkedIssue('')
    setLinkedPR(null)
    setLinkedGitLabIssue(null)
    setLinkedGitLabMR(null)
    setLinkedWorkItem(null)
    setLinkedTaskSourceContext(null)
    if (baseBranchNamesWorkspace) {
      setBaseBranch(undefined)
    }
    setCompareBaseRef(undefined)
    setPushTarget(undefined)
    setBranchNameOverride(undefined)
    setBranchNameOverridePreservesNameEdits(false)
    setReuseEligibleBranch(null)
    setReuseSelectedBranch(false)
    setForkPushWarning(null)
    branchAutoNameRef.current = ''
    setStartFromResetHint(null)
    if (name === lastAutoNameRef.current) {
      setName('')
      lastAutoNameRef.current = ''
    }
    if (noteRef.current === lastAutoNoteRef.current) {
      setNote('')
      lastAutoNoteRef.current = ''
    }
  }, [
    name,
    baseBranchNamesWorkspace,
    branchAutoNameRef,
    lastAutoNameRef,
    lastAutoNoteRef,
    noteRef,
    setBaseBranch,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setCompareBaseRef,
    setForkPushWarning,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR,
    setLinkedTaskSourceContext,
    setLinkedWorkItem,
    setName,
    setNote,
    setPushTarget,
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setStartFromResetHint,
    smartSourceSelectionRef
  ])

  const smartNameSelection = useMemo<SmartWorkspaceNameSelection | null>(() => {
    if (isProjectGroupTarget) {
      return getFolderSmartNameSelection(linkedWorkItem)
    }
    return buildWorkspaceSourceSelection({
      linkedWorkItem,
      // Why: only a branch picked to NAME the workspace becomes a source pill; a base ref
      // chosen in the composer's own picker must leave a typed name on screen.
      baseBranch: baseBranchNamesWorkspace ? baseBranch : undefined
    }) as SmartWorkspaceNameSelection | null
  }, [baseBranch, baseBranchNamesWorkspace, isProjectGroupTarget, linkedWorkItem])

  return {
    handleSmartLinearIssueSelect,
    handleSmartJiraIssueSelect,
    handleSmartMatterIssueSelect,
    handleClearSmartNameSelection,
    smartNameSelection
  }
}
