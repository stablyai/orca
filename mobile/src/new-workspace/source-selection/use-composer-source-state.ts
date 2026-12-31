import { useCallback, useMemo, useRef, useState } from 'react'
import {
  shouldPreserveWorkspaceSourceOnRepoChange,
  type WorkspaceSourceLinkedItem as MobileLinkedWorkItem
} from '../../../../src/shared/new-workspace/workspace-source'
import { useForkPushWarning } from './composer-source-copy'
import type { ComposerBaseState } from './mobile-composer-source-types'
import { useMobileComposerName } from './use-mobile-composer-name'

/** The name, issue and branch as picked, to be put into another composer. */
export type ComposerSourceState = {
  name: string
  autoName: string
  linkedWorkItem: MobileLinkedWorkItem | null
  base: ComposerBaseState
  branch: { refName: string; localBranchName: string } | null
  reuseEligibleBranch: string | null
  reuseSelectedBranch: boolean
  branchCreateIntent: boolean
  forkPushWarning: string | null
}

const NO_BRANCH = {
  base: {},
  branch: null,
  reuseEligibleBranch: null,
  reuseSelectedBranch: false,
  branchCreateIntent: false,
  forkPushWarning: null
}

/** The composer's name and source, and how they go to another composer. */
export function useComposerSourceState(initial: ComposerSourceState | null | undefined) {
  const [linkedWorkItem, setLinkedWorkItem] = useState<MobileLinkedWorkItem | null>(
    initial?.linkedWorkItem ?? null
  )
  const [base, setBase] = useState<ComposerBaseState>(initial?.base ?? {})
  const [reuseEligibleBranch, setReuseEligibleBranch] = useState<string | null>(null)
  const [reuseSelectedBranch, setReuseSelectedBranch] = useState(false)
  const [forkPushWarning, setForkPushWarning] = useForkPushWarning()
  const [resolvingBase, setResolvingBase] = useState(false)
  const [branchCreateIntent, setBranchCreateIntent] = useState(false)

  const branchSelectionRef = useRef<ComposerSourceState['branch']>(null)
  const resolveTokenRef = useRef(0)

  const { name, setName, setNameState, lastAutoNameRef, applyAutoName, isNameAutoManaged } =
    useMobileComposerName(linkedWorkItem, initial)

  const clearBaseAndBranch = useCallback((nextBase: ComposerBaseState = {}) => {
    branchSelectionRef.current = null
    setBranchCreateIntent(false)
    setBase(nextBase)
    setReuseEligibleBranch(null)
    setReuseSelectedBranch(false)
    setForkPushWarning(null)
    // Superseding the token retires the old finally, so clear resolvingBase here to avoid a stuck spinner.
    setResolvingBase(false)
  }, [])

  const branchName = base.branchNameOverride
  // What still applies on another computer: a typed name, and an issue that isn't tied to one checkout.
  const movable = useMemo<ComposerSourceState>(
    () =>
      shouldPreserveWorkspaceSourceOnRepoChange(linkedWorkItem)
        ? {
            ...NO_BRANCH,
            name,
            autoName: lastAutoNameRef.current,
            linkedWorkItem,
            base: { branchNameOverride: branchName }
          }
        : {
            ...NO_BRANCH,
            name: isNameAutoManaged ? '' : name,
            autoName: '',
            linkedWorkItem: null
          },
    [branchName, isNameAutoManaged, lastAutoNameRef, linkedWorkItem, name]
  )
  const isEmpty = !name.trim() && !linkedWorkItem && !base.baseBranch && !branchName

  /** Null when nothing was picked or typed. */
  const snapshot = (): ComposerSourceState | null =>
    isEmpty
      ? null
      : {
          name,
          autoName: lastAutoNameRef.current,
          linkedWorkItem,
          base,
          branch: branchSelectionRef.current,
          reuseEligibleBranch,
          reuseSelectedBranch,
          branchCreateIntent,
          forkPushWarning
        }

  /** Leaves alone what was picked since. */
  const restore = (state: ComposerSourceState): void => {
    if (!isEmpty) {
      return
    }
    resolveTokenRef.current += 1
    setLinkedWorkItem(state.linkedWorkItem)
    setNameState(state.name)
    lastAutoNameRef.current = state.autoName
    clearBaseAndBranch(state.base)
    branchSelectionRef.current = state.branch
    setReuseEligibleBranch(state.reuseEligibleBranch)
    setReuseSelectedBranch(state.reuseSelectedBranch)
    setBranchCreateIntent(state.branchCreateIntent)
    setForkPushWarning(state.forkPushWarning)
  }

  return {
    linkedWorkItem,
    setLinkedWorkItem,
    base,
    setBase,
    reuseEligibleBranch,
    setReuseEligibleBranch,
    reuseSelectedBranch,
    setReuseSelectedBranch,
    forkPushWarning,
    setForkPushWarning,
    resolvingBase,
    setResolvingBase,
    branchCreateIntent,
    setBranchCreateIntent,
    branchSelectionRef,
    resolveTokenRef,
    name,
    setName,
    setNameState,
    lastAutoNameRef,
    applyAutoName,
    isNameAutoManaged,
    clearBaseAndBranch,
    movable,
    isEmpty,
    snapshot,
    restore
  }
}
