import { getDefaultSetupDecision } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { ComposerGroups } from '../composer-groups'

export function composerSetupCardProps(
  groups: Pick<
    ComposerGroups,
    | 'runtimeTargetSelection'
    | 'asyncComposerState'
    | 'setupAgentStartupPolicy'
    | 'derivedComposerState'
  >
) {
  const { isProjectGroupTarget } = groups.runtimeTargetSelection
  const { setupDecision, chooseSetupDecision } = groups.asyncComposerState
  const { policy, changePolicy } = groups.setupAgentStartupPolicy
  const {
    groupSetup,
    setupConfig,
    requiresExplicitSetupChoice,
    shouldWaitForSetupCheck,
    setupPolicy,
    resolvedSetupDecision
  } = groups.derivedComposerState

  return {
    setupConfig: isProjectGroupTarget ? groupSetup.setupConfig : setupConfig,
    requiresExplicitSetupChoice: isProjectGroupTarget
      ? groupSetup.requiresExplicitSetupChoice
      : requiresExplicitSetupChoice,
    setupDecision: isProjectGroupTarget ? groupSetup.decision : setupDecision,
    defaultSetupDecision: isProjectGroupTarget
      ? null
      : shouldWaitForSetupCheck
        ? null
        : getDefaultSetupDecision(Boolean(setupConfig), setupPolicy),
    onSetupDecisionChange: isProjectGroupTarget ? groupSetup.setDecision : chooseSetupDecision,
    setupAgentStartupPolicy: isProjectGroupTarget ? groupSetup.startupPolicy : policy,
    onSetupAgentStartupPolicyChange: isProjectGroupTarget
      ? groupSetup.setStartupPolicy
      : changePolicy,
    shouldWaitForSetupCheck: isProjectGroupTarget
      ? groupSetup.shouldWaitForSetupCheck
      : shouldWaitForSetupCheck,
    resolvedSetupDecision: isProjectGroupTarget
      ? groupSetup.resolvedSetupDecision
      : resolvedSetupDecision
  }
}
