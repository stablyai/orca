/** Local patch (item 188, S2): Matter ISS selection actions for the new-workspace composer. */
import { useCallback } from 'react'
import type { MatterIssue } from '#shared/matter/matter-types'
import {
  buildMatterWorkspaceSource,
  shouldApplyWorkspaceSourceAutoName
} from '#shared/new-workspace/workspace-source'
import { getLinkedWorkItemWorkspaceName } from '#shared/workspace/naming/workspace-name'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { buildMatterIssueSourceContext } from '@/lib/work-items/matter/matter-workspace-source'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { SmartSourceSelection } from './source-selection-decisions'

export type MatterIssueSourceActionDeps = {
  linkedWorkItem: LinkedWorkItemSummary | null
  name: string
  baseBranchNamesWorkspace: boolean
  branchAutoNameRef: { current: string }
  lastAutoNameRef: { current: string }
  smartSourceSelectionRef: { current: SmartSourceSelection | null }
  setBaseBranch: (value: undefined) => void
  setBranchNameOverride: (value: undefined) => void
  setBranchNameOverridePreservesNameEdits: (value: boolean) => void
  setCompareBaseRef: (value: undefined) => void
  setForkPushWarning: (value: null) => void
  setLinkedGitLabIssue: (value: null) => void
  setLinkedGitLabMR: (value: null) => void
  setLinkedIssue: (value: '') => void
  setLinkedPR: (value: null) => void
  setLinkedTaskSourceContext: (value: TaskSourceContext | null) => void
  setLinkedWorkItem: (value: LinkedWorkItemSummary | null) => void
  setName: (value: string) => void
  setPushTarget: (value: undefined) => void
}

export function useMatterIssueSourceActions(deps: MatterIssueSourceActionDeps): {
  handleSmartMatterIssueSelect: (issue: MatterIssue) => void
} {
  const {
    linkedWorkItem,
    name,
    baseBranchNamesWorkspace,
    branchAutoNameRef,
    lastAutoNameRef,
    smartSourceSelectionRef,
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
    setPushTarget
  } = deps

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
      setLinkedTaskSourceContext(buildMatterIssueSourceContext(issue, null))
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
  return { handleSmartMatterIssueSelect }
}
