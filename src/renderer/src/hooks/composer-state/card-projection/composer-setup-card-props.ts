import type { ComposerGroups } from '../composer-groups'

export function composerSetupCardProps(
  groups: Pick<
    ComposerGroups,
    'runtimeTargetSelection' | 'setupAgentStartupPolicy' | 'groupSetup' | 'setupScript'
  >
) {
  const { isProjectGroupTarget } = groups.runtimeTargetSelection
  const { groupSetup, setupScript } = groups
  const { policy, changePolicy } = groups.setupAgentStartupPolicy
  const setup = isProjectGroupTarget ? groupSetup : setupScript

  return {
    setupConfig: setup.setupConfig,
    requiresExplicitSetupChoice: setup.requiresExplicitSetupChoice,
    setupDecision: setup.decision,
    defaultSetupDecision: isProjectGroupTarget ? null : setupScript.defaultDecision,
    onSetupDecisionChange: setup.setDecision,
    setupAgentStartupPolicy: isProjectGroupTarget ? groupSetup.startupPolicy : policy,
    onSetupAgentStartupPolicyChange: isProjectGroupTarget
      ? groupSetup.setStartupPolicy
      : changePolicy,
    shouldWaitForSetupCheck: setup.shouldWaitForSetupCheck,
    resolvedSetupDecision: setup.resolvedSetupDecision
  }
}
