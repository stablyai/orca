import type { StartPageProjects } from '@/lib/workspace/creation/start-page-project-order'
import type { RefObject } from 'react'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostRegistryEntry } from '../../../shared/execution-host/execution-host-registry-entry'
import type { QuickSubmitOptions } from './composer-state/submission/quick-creation-request'
import { useComposerGroups } from './composer-state/use-composer-groups'
import type { ComposerStateInput } from './composer-state/workspace-target/composer-target-store'
import { buildComposerCardProps } from './composer-state/card-projection/composer-card-props'
import {
  composerSnapshotSource,
  readComposerFilled,
  type ComposerFilled,
  type ComposerSnapshotSource
} from './composer-state/composer-choices'
import type { ParentBranchPrefill } from './composer-state/workspace-start-point/parent-branch-start-point'
import type {
  ComposerCardActionProps,
  ComposerCardSourceProps
} from './composer-state/card-projection/composer-card-contract'

export type ComposerCardProps = ComposerCardSourceProps & ComposerCardActionProps

export type UseComposerStateResult = {
  cardProps: ComposerCardProps
  projectChips?: StartPageProjects
  composerRef: RefObject<HTMLDivElement | null>
  nameInputRef: RefObject<HTMLInputElement | null>
  submitQuick: (agent: TuiAgent | null, options?: QuickSubmitOptions) => Promise<void>
  createDisabled: boolean
  prompt: { value: string; onChange: (value: string) => void }
  parentBranchPrefill?: ParentBranchPrefill
  snapshotSource: ComposerSnapshotSource
  /** Reads refs, so only from an effect or event. */
  readFilled: () => ComposerFilled
  hasStoppedForSetup: boolean
  /** Every host this client knows, whichever project is selected. */
  hosts: readonly ExecutionHostRegistryEntry[]
  pendingProjectGroupId: string | null
  awaitingProjectChoice: boolean
  waitForProjectChoice: () => void
  selectAddedProjectGroup: (groupId: string) => boolean
  selectAddedProjectRepo: (repoId: string) => void
}

export function useComposerState(options: ComposerStateInput): UseComposerStateResult {
  const groups = useComposerGroups(options)
  const { cardProps, createDisabled } = buildComposerCardProps(groups)
  return {
    cardProps,
    projectChips: groups.composerTargetStore.projectChips,
    composerRef: groups.asyncComposerState.composerRef,
    nameInputRef: groups.asyncComposerState.nameInputRef,
    submitQuick: groups.quickSubmitAction.submitQuick,
    createDisabled,
    prompt: {
      value: groups.sourceContextState.agentPrompt,
      onChange: groups.sourceContextState.setAgentPrompt
    },
    parentBranchPrefill: groups.workspaceIdentityState.parentBranchPrefill,
    snapshotSource: composerSnapshotSource(groups),
    readFilled: () => readComposerFilled(groups),
    hasStoppedForSetup: groups.asyncComposerState.hasStoppedForSetup,
    hosts: groups.composerTargetStore.hostOptions,
    pendingProjectGroupId: groups.initialTargetState.pendingProjectGroupId,
    awaitingProjectChoice: groups.initialTargetState.awaitingProjectChoice,
    waitForProjectChoice: groups.initialTargetState.waitForProjectChoice,
    selectAddedProjectRepo: groups.branchStartPointActions.selectAddedProjectRepo,
    selectAddedProjectGroup: groups.projectTargetActions.selectAddedProjectGroup
  }
}
