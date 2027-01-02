import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { VoiceKeepRecordingsSetting } from './VoiceKeepRecordingsSetting'

export const off = defineFixture({
  width: 640,
  render: () => (
    <VoiceKeepRecordingsSetting
      voiceSettings={{ ...getDefaultVoiceSettings(), enabled: true }}
      onUpdateVoiceSettings={() => {}}
    />
  )
})

export const on = defineFixture({
  width: 640,
  render: () => (
    <VoiceKeepRecordingsSetting
      voiceSettings={{ ...getDefaultVoiceSettings(), enabled: true, keepRecordings: true }}
      onUpdateVoiceSettings={() => {}}
    />
  )
})
