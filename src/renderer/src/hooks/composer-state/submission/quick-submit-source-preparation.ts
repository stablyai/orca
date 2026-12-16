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
import {
  isCustomAcpAgentId,
  type ChatAgentId
} from '../../../../../shared/agent-launch/custom-acp/custom-acp-agent'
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
      requestedAgent: ChatAgentId | null,
      workspaceNameSeed: string
    ) => {
      const submitLinkedWorkItem =
        smartGitHubResolution.kind === 'none'
          ? linkedWorkItem
          : smartGitHubResolution.linkedWorkItem

      const agent =
        requestedAgent &&
        // A custom agent's own switch already kept it out of the picker when off.
        (isCustomAcpAgentId(requestedAgent) || isTuiAgentEnabled(requestedAgent, disabledTuiAgents))
          ? requestedAgent
          : null

      const submitLinkedIssueNumber =
        smartGitHubResolution.kind === 'none'
          ? parsedLinkedIssueNumber
          : smartGitHubResolution.linkedIssueNumber

      const submitLinkedPR =
        smartGitHubResolution.kind === 'none' ? effectiveLinkedPR : smartGitHubResolution.linkedPR

      // Why: must match the seed shown in the name field, or an auto-managed Jira name reverts to lowercase on submit.
      const submitTitleName = submitLinkedWorkItem
        ? getLinkedWorkItemWorkspaceName(submitLinkedWorkItem, getJiraIssueKeyCasingSeedOptions())
        : null

      const nameIsAutoManaged = !isExplicitWorkspaceNameInput({
        name,
        lastAutoName: lastAutoNameRef.current,
        lookupTextIsQuery: !linkedWorkItem && smartGitHubResolution.kind !== 'none'
      })

      const smartGitHubCreateNames =
        smartGitHubResolution.kind === 'none'
          ? { workspaceName: workspaceNameSeed, displayName: undefined }
          : resolveSmartGitHubCreateNames({
              resolutionKind: smartGitHubResolution.kind,
              smartWorkspaceName: smartGitHubResolution.workspaceName,
              smartDisplayName: smartGitHubResolution.displayName,
              fallbackWorkspaceName: workspaceNameSeed,
              nameIsAutoManaged
            })

      const workspaceName =
        smartGitHubResolution.kind === 'none'
          ? nameIsAutoManaged && submitTitleName
            ? submitTitleName.seedName
            : workspaceNameSeed
          : smartGitHubCreateNames.workspaceName

      if (!workspaceName) {
        return null
      }

      // Retire only Orca-generated names, not user-entered creature words; linked-item seeds require identity checks absent from mobile’s blank-name path. Keep both submit policies aligned.
      const nameWasGenerated = !name.trim() && workspaceName === fallbackCreatureName

      const smartSubmitBaseBranch =
        smartGitHubResolution.kind === 'pr-start-point'
          ? smartGitHubResolution.baseBranch
          : smartGitHubResolution.kind === 'metadata-only' &&
              (effectiveLinkedPR !== null || linkedGitLabMR !== null)
            ? undefined
            : baseBranch

      const submitCompareBaseRef =
        smartGitHubResolution.kind === 'pr-start-point'
          ? smartGitHubResolution.compareBaseRef
          : smartGitHubResolution.kind === 'none'
            ? compareBaseRef
            : undefined

      const submitPushTarget =
        smartGitHubResolution.kind === 'pr-start-point'
          ? smartGitHubResolution.pushTarget
          : smartGitHubResolution.kind === 'none'
            ? pushTarget
            : undefined

      const submitBranchNameOverride =
        smartGitHubResolution.kind === 'pr-start-point'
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
        submitBranchNameOverride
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
