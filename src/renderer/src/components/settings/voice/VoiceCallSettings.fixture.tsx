import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { VoiceCallSettings } from './VoiceCallSettings'

export const automatic = defineFixture({
  width: 640,
  render: () => (
    <VoiceCallSettings
      voiceSettings={{ ...getDefaultVoiceSettings(), enabled: true, dictationLanguage: 'de' }}
      onUpdateVoiceSettings={() => {}}
    />
  )
})
