import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../../shared/orca-profiles/constants'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { setSourceControlActionDefault } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { VoiceCleanupSettings } from './VoiceCleanupSettings'

function customCommandFixture(customAgentCommand: string, aiCleanup: boolean) {
  const base = getDefaultSettings('/tmp/orca-fixture')
  const sourceControlAi = normalizeSourceControlAiSettings(
    base.sourceControlAi,
    base.commitMessageAi
  )
  const voice = {
    ...getDefaultVoiceSettings(),
    enabled: true,
    aiCleanup,
    aiCleanupConsentAgent: aiCleanup ? CUSTOM_AGENT_ID : undefined
  }
  const settings = {
    ...base,
    voice,
    sourceControlAi: {
      ...sourceControlAi,
      customAgentCommand,
      actions: setSourceControlActionDefault(sourceControlAi.actions, 'dictationCleanup', {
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
        voiceSettings={voice}
        onUpdateVoiceSettings={() => {}}
        writeSourceControlAiSettings={async () => {}}
      />
    )
  })
}

export const customCommandEmpty = customCommandFixture('', false)

export const customCommandOn = customCommandFixture('ollama run llama3.1 {prompt}', true)
