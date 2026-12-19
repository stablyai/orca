import type { ComposerModel } from '../composer-model'

type QuickSubmitSourcePreparationInput = Pick<
  ComposerModel,
  | 'baseBranch'
  | 'branchNameOverride'
  | 'compareBaseRef'
  | 'disabledTuiAgents'
  | 'effectiveLinkedPR'
  | 'decisions'
  | 'fallbackCreatureName'
  | 'lastAutoNameRef'
  | 'linkedGitLabMR'
  | 'linkedWorkItem'
  | 'name'
  | 'parsedLinkedIssueNumber'
  | 'pushTarget'
>

import { useCallback } from 'react'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { PendingSmartGitHubSubmitResolution } from '../linked-work-items/source-selection-decisions'

export function useQuickSubmitSourcePreparation(input: QuickSubmitSourcePreparationInput) {
  const {
    baseBranch,
    branchNameOverride,
    compareBaseRef,
    disabledTuiAgents,
    effectiveLinkedPR,
    decisions,
    fallbackCreatureName,
    lastAutoNameRef,
    linkedGitLabMR,
    linkedWorkItem,
    name,
    parsedLinkedIssueNumber,
    pushTarget
  } = input
  const { isExplicitWorkspaceNameInput, resolveSmartGitHubCreateNames } = decisions

  const prepareQuickSubmitSource = useCallback(
    (
      smartGitHubResolution: PendingSmartGitHubSubmitResolution,
      requestedAgent: TuiAgent | null,
      workspaceNameSeed: string
    ) => {
      const isGitHubSmartResolution =
        smartGitHubResolution.kind === 'metadata-only' ||
        smartGitHubResolution.kind === 'pr-start-point'
      const hasResolvedStartPoint =
        smartGitHubResolution.kind === 'pr-start-point' ||
        smartGitHubResolution.kind === 'gitlab-mr-start-point'

      const submitLinkedWorkItem = isGitHubSmartResolution
        ? smartGitHubResolution.linkedWorkItem
        : linkedWorkItem

      const agent =
        requestedAgent && isTuiAgentEnabled(requestedAgent, disabledTuiAgents)
          ? requestedAgent
          : null

      const submitLinkedIssueNumber = isGitHubSmartResolution
        ? smartGitHubResolution.linkedIssueNumber
        : parsedLinkedIssueNumber

      const submitLinkedPR = isGitHubSmartResolution
        ? smartGitHubResolution.linkedPR
        : effectiveLinkedPR

      // Why: must match the seed shown in the name field, or an auto-managed Jira name reverts to lowercase on submit.
      const submitTitleName = submitLinkedWorkItem
        ? getLinkedWorkItemWorkspaceName(submitLinkedWorkItem, getJiraIssueKeyCasingSeedOptions())
        : null

      const nameIsAutoManaged = !isExplicitWorkspaceNameInput({
        name,
        lastAutoName: lastAutoNameRef.current,
        lookupTextIsQuery: !linkedWorkItem && isGitHubSmartResolution
      })

      const smartGitHubCreateNames = isGitHubSmartResolution
        ? resolveSmartGitHubCreateNames({
            resolutionKind: smartGitHubResolution.kind,
            smartWorkspaceName: smartGitHubResolution.workspaceName,
            smartDisplayName: smartGitHubResolution.displayName,
            fallbackWorkspaceName: workspaceNameSeed,
            nameIsAutoManaged
          })
        : { workspaceName: workspaceNameSeed, displayName: undefined }

      const workspaceName = isGitHubSmartResolution
        ? smartGitHubCreateNames.workspaceName
        : nameIsAutoManaged && submitTitleName
          ? submitTitleName.seedName
          : workspaceNameSeed

      if (!workspaceName) {
        return null
      }

      // Retire only Orca-generated names, not user-entered creature words; linked-item seeds require identity checks absent from mobile’s blank-name path. Keep both submit policies aligned.
      const nameWasGenerated = !name.trim() && workspaceName === fallbackCreatureName

      const smartSubmitBaseBranch = hasResolvedStartPoint
        ? smartGitHubResolution.baseBranch
        : smartGitHubResolution.kind === 'metadata-only' &&
            (effectiveLinkedPR !== null || linkedGitLabMR !== null)
          ? undefined
          : baseBranch

      const submitCompareBaseRef = hasResolvedStartPoint
        ? smartGitHubResolution.compareBaseRef
        : smartGitHubResolution.kind === 'none'
          ? compareBaseRef
          : undefined

      const submitPushTarget = hasResolvedStartPoint
        ? smartGitHubResolution.pushTarget
        : smartGitHubResolution.kind === 'none'
          ? pushTarget
          : undefined

      const submitBranchNameOverride = hasResolvedStartPoint
        ? smartGitHubResolution.branchNameOverride
        : smartGitHubResolution.kind === 'none'
          ? branchNameOverride
          : undefined

      return {
        submitLinkedWorkItem,
        agent,
        submitLinkedIssueNumber,
        submitLinkedPR,
        submitTitleName,
        nameIsAutoManaged,
        smartGitHubCreateNames,
        workspaceName,
        nameWasGenerated,
        smartSubmitBaseBranch,
        submitCompareBaseRef,
        submitPushTarget,
        submitBranchNameOverride,
        includeGitLabLinks: !isGitHubSmartResolution
      }
    },
    [
      baseBranch,
      branchNameOverride,
      disabledTuiAgents,
      effectiveLinkedPR,
      fallbackCreatureName,
      linkedGitLabMR,
      isExplicitWorkspaceNameInput,
      linkedWorkItem,
      name,
      parsedLinkedIssueNumber,
      resolveSmartGitHubCreateNames,
      pushTarget,
      compareBaseRef,
      lastAutoNameRef
    ]
  )

  return {
    prepareQuickSubmitSource
  }
}
