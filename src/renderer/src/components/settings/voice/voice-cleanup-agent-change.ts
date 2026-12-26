import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import type { SourceControlAiSettingsInput } from '../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { resolveDictationCleanupAgent } from '../../../../../shared/speech/dictation/dictation-cleanup'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  setSourceControlActionDefault,
  type SourceControlActionRecipe
} from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'

type VoiceCleanupAgentChangeInput = {
  settings: SourceControlAiSettingsInput
  voiceSettings: Pick<VoiceSettings, 'aiCleanup' | 'aiCleanupConsentAgent'>
  selection: string | null
}

type VoiceCleanupAgentChangePlan =
  | { kind: 'confirm'; agentId: string }
  | { kind: 'save' }
  | { kind: 'unavailable' }

export function dictationCleanupActionAgentId(
  selection: string | null
): SourceControlActionRecipe['agentId'] {
  return selection === null || isTuiAgent(selection) ? selection : CUSTOM_AGENT_ID
}

export function planVoiceCleanupAgentChange({
  settings,
  voiceSettings,
  selection
}: VoiceCleanupAgentChangeInput): VoiceCleanupAgentChangePlan {
  if (voiceSettings.aiCleanup !== true) {
    return { kind: 'save' }
  }
  const config = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  const actionAgentId = dictationCleanupActionAgentId(selection)
  const agentId =
    resolveDictationCleanupAgent({
      ...settings,
      sourceControlAi: {
        ...config,
        actions: setSourceControlActionDefault(config.actions, 'dictationCleanup', {
          agentId: actionAgentId
        })
      }
    }) ?? actionAgentId
  if (!agentId) {
    return { kind: 'unavailable' }
  }
  if (agentId !== voiceSettings.aiCleanupConsentAgent) {
    return { kind: 'confirm', agentId }
  }
  return { kind: 'save' }
}
