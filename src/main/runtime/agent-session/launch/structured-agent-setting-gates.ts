import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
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
    onSettingsChanged?: (
      ...args: Parameters<NonNullable<RuntimeStore['onSettingsChanged']>>
    ) => (() => void) | undefined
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
  | 'transientRecovery'
  | 'sharedCodexServers'
> {
  return {
    resolveAgentFullAccess: (agent) =>
      isTuiAgent(agent) && preModeChatGetsFullAccess(agent, getSettings(), process.platform),
    nativeChatClaudeArtifactTool: () => getSettings().nativeChatClaudeArtifactTool === true,
    nativeChatBackgroundCompaction: () => getSettings().nativeChatBackgroundCompaction === true,
    piExtensionPolicy: () => {
      if (pendingAgentHookBirthProof()) {
        return { managed: false, rosterFallback: true }
      }
      const settings = getSettings()
      const phase = readAgentHookAdmissionPhase(settings)
      return {
        managed: phase !== 'waiting' && isAgentStatusHooksEnabledForAgent(settings, 'pi'),
        rosterFallback: phase !== null
      }
    },
    nativeChatPromptSuggestions: () => nativeChatShowsPromptSuggestions(getSettings()),
    sidecarPromptSuggestions: {
      isEnabled: () => nativeChatUsesSidecarPromptSuggestions(getSettings()),
      getSettings: () => getSettings(),
      ...(options?.onSettingsChanged ? { onSettingsChanged: options.onSettingsChanged } : {}),
      ...(options?.getAgentEnvResolvers
        ? { getAgentEnvResolvers: options.getAgentEnvResolvers }
        : {})
    },
    transientRecovery: {
      enabled: () => getSettings().nativeChatAutoContinueOnTransientError === true,
      onDisabled: (listener) =>
        options?.onSettingsChanged?.((updates) => {
          if (updates.nativeChatAutoContinueOnTransientError === false) {
            listener()
          }
        }) ?? (() => {})
    },
    // Offered for this computer's chats only: a remote or WSL server runs plain Node, not Electron.
    sharedCodexServers: () =>
      process.versions.electron !== undefined && sharedCodexServersEnabled(getSettings())
  }
}
