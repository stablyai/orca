import { preModeChatGetsFullAccess } from '#shared/agent-launch/permissions/pre-mode-chat-full-access'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { StructuredAgentSessionRuntimeDeps } from '../installation/structured-agent-session-runtime-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  nativeChatShowsPromptSuggestions,
  nativeChatUsesSidecarPromptSuggestions
} from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { sharedCodexServersEnabled } from '../../../codex/app-server/shared-servers/codex-shared-server-rollout'

/** Per-agent chat gates read from this host's current settings. */
export function structuredAgentSettingGates(
  getSettings: () => ReturnType<RuntimeStore['getSettings']>,
  options?: {
    onSettingsChanged?: NonNullable<
      StructuredAgentSessionRuntimeDeps['sidecarPromptSuggestions']
    >['onSettingsChanged']
    getAgentEnvResolvers?: NonNullable<
      StructuredAgentSessionRuntimeDeps['sidecarPromptSuggestions']
    >['getAgentEnvResolvers']
  }
): Pick<
  StructuredAgentSessionRuntimeDeps,
  | 'resolveAgentFullAccess'
  | 'nativeChatClaudeArtifactTool'
  | 'nativeChatBackgroundCompaction'
  | 'piExtensionPolicy'
  | 'nativeChatPromptSuggestions'
  | 'sidecarPromptSuggestions'
  | 'sharedCodexServers'
> {
  return {
    resolveAgentFullAccess: (agent) =>
      isTuiAgent(agent) && preModeChatGetsFullAccess(agent, getSettings(), process.platform),
    nativeChatClaudeArtifactTool: () => getSettings().nativeChatClaudeArtifactTool === true,
    nativeChatBackgroundCompaction: () => getSettings().nativeChatBackgroundCompaction === true,
    piExtensionPolicy: () => ({ managed: false, rosterFallback: true }),
    nativeChatPromptSuggestions: () => nativeChatShowsPromptSuggestions(getSettings()),
    sidecarPromptSuggestions: {
      isEnabled: () => nativeChatUsesSidecarPromptSuggestions(getSettings()),
      getSettings: () => getSettings(),
      ...(options?.onSettingsChanged ? { onSettingsChanged: options.onSettingsChanged } : {}),
      ...(options?.getAgentEnvResolvers
        ? { getAgentEnvResolvers: options.getAgentEnvResolvers }
        : {})
    },
    // Offered for this computer's chats only: a remote or WSL server runs plain Node, not Electron.
    sharedCodexServers: () =>
      process.versions.electron !== undefined && sharedCodexServersEnabled(getSettings())
  }
}
