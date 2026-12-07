import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  GlobalRulesLinkParams,
  GlobalRulesReadParams,
  GlobalRulesSaveParams,
  GlobalRulesUnlinkParams
} from '../../../../../shared/rpc-contract/global-rules-params'
import {
  linkGlobalRulesTarget,
  readGlobalRulesState,
  saveGlobalRulesContent,
  unlinkGlobalRulesTarget
} from '../../../../global-rules/global-rules-service'
import {
  detectAgentsOnHost,
  HOST_DEFAULT_AGENT_DETECTION
} from '../../../../preflight/workspace-agent-detection'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { defineMethod, notShared } from '../../core'
import { hostDetectionOptions } from '../preflight/preflight'

async function detectHostTuiAgents(runtime: OrcaRuntimeService): Promise<TuiAgent[]> {
  const detected: string[] = await detectAgentsOnHost(
    HOST_DEFAULT_AGENT_DETECTION,
    hostDetectionOptions(runtime)
  ).catch((): string[] => [])
  return detected.filter(isTuiAgent)
}

export const GLOBAL_RULES_METHODS = [
  defineMethod({
    name: 'globalRules.read',
    ...notShared('workspace'),
    params: GlobalRulesReadParams,
    handler: async (_params, { runtime }) =>
      readGlobalRulesState({ detectedAgents: await detectHostTuiAgents(runtime) })
  }),
  defineMethod({
    name: 'globalRules.save',
    ...notShared('workspace'),
    params: GlobalRulesSaveParams,
    handler: async (params, { runtime }) =>
      saveGlobalRulesContent(params.content, { detectedAgents: await detectHostTuiAgents(runtime) })
  }),
  defineMethod({
    name: 'globalRules.link',
    ...notShared('workspace'),
    params: GlobalRulesLinkParams,
    handler: async (params, { runtime }) =>
      linkGlobalRulesTarget(params.targetId, params.onConflict ?? 'refuse', {
        detectedAgents: await detectHostTuiAgents(runtime)
      })
  }),
  defineMethod({
    name: 'globalRules.unlink',
    ...notShared('workspace'),
    params: GlobalRulesUnlinkParams,
    handler: async (params, { runtime }) =>
      unlinkGlobalRulesTarget(params.targetId, {
        detectedAgents: await detectHostTuiAgents(runtime)
      })
  })
] as const
