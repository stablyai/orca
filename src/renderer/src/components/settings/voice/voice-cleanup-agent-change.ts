import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import type { SourceControlAiSettingsInput } from '../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { resolveDictationCleanupAgent } from '../../../../../shared/speech/dictation/dictation-cleanup'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { setSourceControlActionDefault } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'

type VoiceCleanupAgentChangeInput = {
  settings: SourceControlAiSettingsInput
  voiceSettings: Pick<VoiceSettings, 'aiCleanup' | 'aiCleanupConsentAgent'>
  selection: string | null
}

export type VoiceCleanupAgentChangePlan =
  | { kind: 'confirm'; agentId: string; selection: string | null }
  | { kind: 'save'; selection: string | null }
  | { kind: 'unavailable' }

export function planVoiceCleanupAgentChange({
  settings,
  voiceSettings,
  selection
}: VoiceCleanupAgentChangeInput): VoiceCleanupAgentChangePlan {
  const config = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  const actionAgentId = selection === null || isTuiAgent(selection) ? selection : CUSTOM_AGENT_ID
  const next = resolveDictationCleanupAgent({
    ...settings,
    sourceControlAi: {
      ...config,
      actions: setSourceControlActionDefault(config.actions, 'dictationCleanup', {
        agentId: actionAgentId
      })
    }
  })
  if (voiceSettings.aiCleanup !== true) {
    return { kind: 'save', selection }
  }
  const agentId = next ?? actionAgentId
  if (!agentId) {
    return { kind: 'unavailable' }
  }
  if (agentId !== voiceSettings.aiCleanupConsentAgent) {
    return { kind: 'confirm', agentId, selection }
  }
  return { kind: 'save', selection }
}
