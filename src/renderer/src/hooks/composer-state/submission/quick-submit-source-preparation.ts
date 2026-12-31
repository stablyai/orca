import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { getLinkedWorkItemWorkspaceName } from '#shared/workspace/naming/workspace-name'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import type { PendingSmartGitHubSubmitResolution } from '../linked-work-items/source-selection-decisions'
import { isExplicitWorkspaceNameInput, resolveSmartGitHubCreateNames } from '../composer-decisions'

export function useQuickSubmitSourcePreparation(
  groups: Pick<
    ComposerGroups,
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'disabledTuiAgents'
    | 'asyncComposerState'
    | 'derivedComposerState'
    | 'multipleCreateReset'
  >
) {
  const { linkedWorkItem, name } = groups.sourceContextState
  const { baseBranch, branchNameOverride, compareBaseRef, linkedGitLabMR, pushTarget } =
    groups.workspaceIdentityState
  const { disabledTuiAgents } = groups
  const { lastAutoNameRef } = groups.asyncComposerState
  const { sentTextsRef } = groups.multipleCreateReset
  const { effectiveLinkedPR, fallbackCreatureName, parsedLinkedIssueNumber } =
    groups.derivedComposerState

  const prepareQuickSubmitSource = useCallback(
    (
      smartGitHubResolution: PendingSmartGitHubSubmitResolution,
      requestedAgent: string | null,
      workspaceNameSeed: string
    ) => {
      const submitLinkedWorkItem =
        smartGitHubResolution.kind === 'none'
          ? linkedWorkItem
          : smartGitHubResolution.linkedWorkItem

      const agent =
        requestedAgent &&
        (!isTuiAgent(requestedAgent) || isTuiAgentEnabled(requestedAgent, disabledTuiAgents))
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
        lastAutoName: sentTextsRef.current?.autoName ?? lastAutoNameRef.current,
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
      linkedWorkItem,
      name,
      parsedLinkedIssueNumber,
      pushTarget,
      compareBaseRef,
      lastAutoNameRef,
      sentTextsRef
    ]
  )

  return {
    prepareQuickSubmitSource
  }
}
