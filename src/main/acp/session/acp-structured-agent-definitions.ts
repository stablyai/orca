import { AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID } from '#shared/agent-session/options/selection/agent-default-model-consent'
import type { StructuredAgentDefinition } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { agentHostName } from '#shared/agent-launch/catalog/agent-host-name'
import { customAcpAgentConfigFor } from '../launch/custom-acp-launch-registry'
import { AGENT_CHAT_PERMISSION_MODES } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  isManagedAgentCli,
  managedAgentCli
} from '../../managed-agent-cli/managed-agent-cli-registry'

export function acpAgentName(agent: string): string {
  return isTuiAgent(agent) ? agentHostName(agent) : (customAcpAgentConfigFor(agent)?.name ?? agent)
}

export const ACP_HANDLE_TRANSPORT = 'acp'

const ACP_OPTION_KEYS: ReadonlySet<string> = new Set(['model', 'effort'])

function isAcpStructuredOptionKey(key: string): boolean {
  return ACP_OPTION_KEYS.has(key)
}

export function acpStructuredAgentDefinition(spec: AcpLaunchSpec): StructuredAgentDefinition {
  const { agent, managedRuntime, hostBackend } = spec
  const permissionModes = spec.custom
    ? spec.permissionModeConfig
      ? AGENT_CHAT_PERMISSION_MODES.filter(
          (mode) => spec.permissionModeConfig?.values[mode] !== undefined
        )
      : (['ask', 'full-access'] as const)
    : undefined
  return {
    agent,
    ...(spec.displayName ? { displayName: spec.displayName } : {}),
    ...(spec.iconUrl ? { iconUrl: spec.iconUrl } : {}),
    ...(spec.iconUrl && spec.iconMonochrome ? { iconMonochrome: true as const } : {}),
    ...(permissionModes ? { permissionModes } : {}),
    ...(spec.custom ? { custom: true as const } : {}),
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
      chatModelSplitsVariant: spec.dialect.chatModelSplitsVariant,
      recordedModel: spec.conversationBackend?.recordedModel,
      switchedEffort: spec.dialect.switchedEffort
    }
  }
}
