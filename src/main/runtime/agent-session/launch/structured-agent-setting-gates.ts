import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { preModeChatGetsFullAccess } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { StructuredAgentSessionRuntimeDeps } from '../installation/structured-agent-session-runtime-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { nativeChatShowsPromptSuggestions } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { sharedCodexServersEnabled } from '../../../codex/app-server/shared-servers/codex-shared-server-rollout'

/** Per-agent chat gates read from this host's current settings. */
export function structuredAgentSettingGates(
  getSettings: () => ReturnType<RuntimeStore['getSettings']>
): Pick<
  StructuredAgentSessionRuntimeDeps,
  | 'resolveAgentFullAccess'
  | 'nativeChatClaudeArtifactTool'
  | 'nativeChatBackgroundCompaction'
  | 'piManagedExtensionsEnabled'
  | 'nativeChatPromptSuggestions'
  | 'sharedCodexServers'
> {
  return {
    resolveAgentFullAccess: (agent) =>
      isTuiAgent(agent) && preModeChatGetsFullAccess(agent, getSettings(), process.platform),
    nativeChatClaudeArtifactTool: () => getSettings().nativeChatClaudeArtifactTool === true,
    nativeChatBackgroundCompaction: () => getSettings().nativeChatBackgroundCompaction === true,
    piManagedExtensionsEnabled: () => isAgentStatusHooksEnabledForAgent(getSettings(), 'pi'),
    nativeChatPromptSuggestions: () => nativeChatShowsPromptSuggestions(getSettings()),
    // Every host reads its own switch: a remote or WSL server too, though it runs plain Node.
    sharedCodexServers: () => sharedCodexServersEnabled(getSettings())
  }
}
