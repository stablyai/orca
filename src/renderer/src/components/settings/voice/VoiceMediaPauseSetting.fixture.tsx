import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { VoiceSilenceStopSetting } from './VoiceSilenceStopSetting'
import { VoiceMediaPauseSetting } from './VoiceMediaPauseSetting'

const baseVoice = { ...getDefaultVoiceSettings(), enabled: true }

export const off = defineFixture({
  width: 720,
  render: () => (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <SettingsGroup title="Microphone">
        <VoiceSilenceStopSetting voiceSettings={baseVoice} onUpdateVoiceSettings={() => {}} />
        <VoiceMediaPauseSetting voiceSettings={baseVoice} onUpdateVoiceSettings={() => {}} />
      </SettingsGroup>
    </div>
  )
})

export const on = defineFixture({
  width: 720,
  render: () => {
    const voice = {
      ...baseVoice,
      pauseMediaWhileDictating: true,
      pauseMediaStartDelayMs: 300,
      pauseMediaResumeDelayMs: 1000
    }
    return (
      <div className="settings-view-shell bg-background p-8 text-foreground">
        <SettingsGroup title="Microphone">
          <VoiceSilenceStopSetting voiceSettings={voice} onUpdateVoiceSettings={() => {}} />
          <VoiceMediaPauseSetting voiceSettings={voice} onUpdateVoiceSettings={() => {}} />
        </SettingsGroup>
      </div>
    )
  }
})
