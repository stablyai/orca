import type {
  GlobalRulesConflictResolution,
  GlobalRulesMutationResult,
  GlobalRulesState,
  GlobalRulesTargetId
} from '../../../../shared/global-rules/global-rules-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

export function readGlobalRules(target: RuntimeClientTarget): Promise<GlobalRulesState> {
  return callRuntimeRpc<GlobalRulesState>(target, 'globalRules.read', {})
}

export function saveGlobalRules(
  target: RuntimeClientTarget,
  content: string
): Promise<GlobalRulesState> {
  return callRuntimeRpc<GlobalRulesState>(target, 'globalRules.save', { content })
}

export function linkGlobalRulesTarget(
  target: RuntimeClientTarget,
  targetId: GlobalRulesTargetId,
  onConflict: GlobalRulesConflictResolution = 'refuse'
): Promise<GlobalRulesMutationResult> {
  return callRuntimeRpc<GlobalRulesMutationResult>(target, 'globalRules.link', {
    targetId,
    onConflict
  })
}

export function unlinkGlobalRulesTarget(
  target: RuntimeClientTarget,
  targetId: GlobalRulesTargetId
): Promise<GlobalRulesMutationResult> {
  return callRuntimeRpc<GlobalRulesMutationResult>(target, 'globalRules.unlink', { targetId })
}
