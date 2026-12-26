import { getDefaultSetupDecision } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { ComposerGroups } from '../composer-groups'

export function composerSetupCardProps(
  groups: Pick<
    ComposerGroups,
    'runtimeTargetSelection' | 'asyncComposerState' | 'providerRuntimeSync' | 'derivedComposerState'
  >
) {
  const { isProjectGroupTarget } = groups.runtimeTargetSelection
  const { setupDecision, chooseSetupDecision, setupAgentStartupPolicy } = groups.asyncComposerState
  const { handleSetupAgentStartupPolicyChange } = groups.providerRuntimeSync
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
    setupAgentStartupPolicy: isProjectGroupTarget
      ? groupSetup.startupPolicy
      : setupAgentStartupPolicy,
    onSetupAgentStartupPolicyChange: isProjectGroupTarget
      ? groupSetup.setStartupPolicy
      : handleSetupAgentStartupPolicyChange,
    shouldWaitForSetupCheck: isProjectGroupTarget
      ? groupSetup.shouldWaitForSetupCheck
      : shouldWaitForSetupCheck,
    resolvedSetupDecision: isProjectGroupTarget
      ? groupSetup.resolvedSetupDecision
      : resolvedSetupDecision
  }
}
