import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../../shared/orca-profiles/constants'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { setSourceControlActionDefault } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { VoiceCleanupSettings } from './VoiceCleanupSettings'

function makeFixture(options: { customAgentCommand: string; aiCleanup: boolean }) {
  const baseSettings = getDefaultSettings('/tmp/orca-fixture')
  const baseSourceControlAi = normalizeSourceControlAiSettings(
    baseSettings.sourceControlAi,
    baseSettings.commitMessageAi
  )
  const voiceSettings = {
    ...getDefaultVoiceSettings(),
    enabled: true,
    aiCleanup: options.aiCleanup,
    aiCleanupConsentAgent: options.aiCleanup ? CUSTOM_AGENT_ID : undefined
  }
  const settings = {
    ...baseSettings,
    voice: voiceSettings,
    sourceControlAi: {
      ...baseSourceControlAi,
      customAgentCommand: options.customAgentCommand,
      actions: setSourceControlActionDefault(baseSourceControlAi.actions, 'dictationCleanup', {
        agentId: CUSTOM_AGENT_ID
      })
    }
  }
  return defineFixture({
    width: 640,
    store: { settings },
    render: () => (
      <VoiceCleanupSettings
        settings={settings}
        voiceSettings={voiceSettings}
        onUpdateVoiceSettings={() => {}}
        writeSourceControlAiSettings={async () => {}}
      />
    )
  })
}

export const customCommandEmpty = makeFixture({ customAgentCommand: '', aiCleanup: false })

export const customCommandConfigured = makeFixture({
  customAgentCommand: 'ollama run llama3.1',
  aiCleanup: true
})
