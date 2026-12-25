import { useCallback } from 'react'
import type { JiraIssue } from '../../../../../shared/jira/jira-types'
import type { SmartWorkspaceGiteaItem } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import {
  buildGiteaWorkspaceSource,
  buildJiraWorkspaceSource,
  shouldApplyWorkspaceSourceAutoName
} from '../../../../../shared/new-workspace/workspace-source'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import type { JiraIssueSelectOptions } from '@/components/new-workspace/name-field/smart-workspace-name-field-model'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { ComposerModel } from '../composer-model'

type TaskSourceItemActionsInput = Pick<
  ComposerModel,
  | 'baseBranchNamesWorkspace'
  | 'branchAutoNameRef'
  | 'lastAutoNameRef'
  | 'linkedWorkItem'
  | 'name'
  | 'setBaseBranch'
  | 'setBranchNameOverride'
  | 'setBranchNameOverridePreservesNameEdits'
  | 'setCompareBaseRef'
  | 'setForkPushWarning'
  | 'setLinkedGitLabIssue'
  | 'setLinkedGitLabMR'
  | 'setLinkedIssue'
  | 'setLinkedPR'
  | 'setLinkedTaskSourceContext'
  | 'setLinkedWorkItem'
  | 'setName'
  | 'setPushTarget'
  | 'smartSourceSelectionRef'
>

/** Linking a source item that only a task source publishes (Jira, Gitea). */
export function useTaskSourceItemActions(input: TaskSourceItemActionsInput) {
  const {
    baseBranchNamesWorkspace,
    branchAutoNameRef,
    lastAutoNameRef,
    linkedWorkItem,
    name,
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
  } = input

  const selectTaskSourceItem = useCallback(
    (
      linkedItem: LinkedWorkItemSummary,
      sourceContext: TaskSourceContext | null,
      options?: JiraIssueSelectOptions
    ): void => {
      smartSourceSelectionRef.current = null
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
      // Why: the item lookup is async, so a name the user typed while it resolved must survive.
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

  const handleSmartJiraIssueSelect = useCallback(
    (issue: JiraIssue, sourceContext: TaskSourceContext, options?: JiraIssueSelectOptions): void =>
      selectTaskSourceItem(buildJiraWorkspaceSource(issue), sourceContext, options),
    [selectTaskSourceItem]
  )
  const handleSmartGiteaItemSelect = useCallback(
    (item: SmartWorkspaceGiteaItem): void =>
      selectTaskSourceItem(buildGiteaWorkspaceSource(item), item.sourceContext),
    [selectTaskSourceItem]
  )

  return { handleSmartJiraIssueSelect, handleSmartGiteaItemSelect }
}
