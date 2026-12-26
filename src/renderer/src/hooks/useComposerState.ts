import type { RefObject } from 'react'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { QuickSubmitOptions } from './composer-state/submission/quick-creation-request'
import { useComposerGroups } from './composer-state/use-composer-groups'
import type { ComposerStateInput } from './composer-state/workspace-target/composer-target-store'
import { buildComposerCardProps } from './composer-state/card-projection/composer-card-props'
import type { ParentBranchPrefill } from './composer-state/workspace-start-point/parent-branch-start-point'
import type {
  ComposerCardActionProps,
  ComposerCardSourceProps
} from './composer-state/card-projection/composer-card-contract'

export type ComposerCardProps = ComposerCardSourceProps & ComposerCardActionProps

export type UseComposerStateResult = {
  cardProps: ComposerCardProps
  composerRef: RefObject<HTMLDivElement | null>
  onComposerNodeChange: (node: HTMLDivElement | null) => void
  promptTextareaRef: RefObject<HTMLTextAreaElement | null>
  nameInputRef: RefObject<HTMLInputElement | null>
  submitQuick: (agent: TuiAgent | null, options?: QuickSubmitOptions) => Promise<void>
  createDisabled: boolean
  parentBranchPrefill?: ParentBranchPrefill
  selectAddedProjectGroup: (groupId: string) => boolean
  selectAddedProjectRepo: (repoId: string) => void
}

export function useComposerState(options: ComposerStateInput): UseComposerStateResult {
  const groups = useComposerGroups(options)
  const { cardProps, createDisabled } = buildComposerCardProps(groups)
  return {
    cardProps,
    composerRef: groups.asyncComposerState.composerRef,
    onComposerNodeChange: groups.providerRuntimeSync.handleComposerNodeChange,
    promptTextareaRef: groups.asyncComposerState.promptTextareaRef,
    nameInputRef: groups.asyncComposerState.nameInputRef,
    submitQuick: groups.quickSubmitAction.submitQuick,
    createDisabled,
    parentBranchPrefill: groups.workspaceIdentityState.parentBranchPrefill,
    selectAddedProjectRepo: groups.branchStartPointActions.selectAddedProjectRepo,
    selectAddedProjectGroup: groups.projectTargetActions.selectAddedProjectGroup
  }
}
