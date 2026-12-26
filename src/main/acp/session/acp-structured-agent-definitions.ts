import { AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID } from '#shared/agent-session/options/selection/agent-default-model-consent'
import type { StructuredAgentDefinition } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { agentHostName } from '../../../shared/agent-launch/catalog/agent-host-name'
import {
  isManagedAgentCli,
  managedAgentCli
} from '../../managed-agent-cli/managed-agent-cli-registry'

export function acpAgentName(agent: string): string {
  return agentHostName(agent)
}

export const ACP_HANDLE_TRANSPORT = 'acp'

const ACP_OPTION_KEYS: ReadonlySet<string> = new Set(['model', 'effort'])

export function isAcpStructuredOptionKey(key: string): boolean {
  return ACP_OPTION_KEYS.has(key)
}

export function acpStructuredAgentDefinition(spec: AcpLaunchSpec): StructuredAgentDefinition {
  const { agent, managedRuntime, hostBackend } = spec
  return {
    agent,
    handleTransport: ACP_HANDLE_TRANSPORT,
    ...spec.account.pin,
    instructionsEachStart: spec.instructions?.eachStart ?? false,
    ...(spec.dialect.reactiveWakeups || spec.dialect.wakesOnBackgroundExit
      ? { wakesOnBackgroundExit: 'fallback' as const }
      : {}),
    ...(spec.dialect.steerCommand || spec.dialect.sessionSteering?.live
      ? { liveSteering: true as const }
      : {}),
    capabilities: {
      // ACP has no stable rewind or goal methods: Orca rewinds into a fresh session.
      rewind: true,
      portableRewind: true,
      // Imported tips need native terminal evidence; Grok's importer does not observe it yet.
      ...(spec.transcriptImport && ['omp', 'opencode', 'opencode2'].includes(spec.agent)
        ? { fork: 'tip' as const, portableFork: true as const }
        : { fork: 'portable' as const }),
      compact: spec.compaction === true,
      compactInstructions: spec.compactionInstructions === true,
      threadGoal: false,
      contextUsage: true,
      // Narrowed by each agent's advertised startup capabilities.
      imagePrompts: true,
      steering:
        (spec.dialect.sessionSteering && !spec.dialect.sessionSteering.live) ||
        spec.dialect.promptSteers
          ? 'inject'
          : 'queue',
      approvalEnforcement: 'orca'
    },
    ...(managedRuntime && { managedRuntime: () => managedRuntime.pin() !== null }),
    ...(isManagedAgentCli(agent) && { managedRuntime: () => managedAgentCli(agent).available() }),
    ...(hostBackend && { runsHostProgram: (home) => hostBackend.pins(home) }),
    ...(hostBackend?.ownLogin && { usesOwnLogin: hostBackend.ownLogin }),
    restingOptions: {
      acceptsKey: (key) =>
        isAcpStructuredOptionKey(key) ||
        (spec.dialect.modelValues !== undefined && key === AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID) ||
        (spec.dialect.fastConfigId !== undefined && key === 'fastMode') ||
        (spec.dialect.interactionModes !== undefined && key === 'interactionMode'),
      // Populate catalogs from live agents.
      fallbackModels: () => null,
      effortDefaultsToModel: false,
      listedSelection: spec.dialect.listedSelection,
      recordedModel: spec.conversationBackend?.recordedModel,
      switchedEffort: spec.dialect.switchedEffort
    }
  }
}
