import { useMemo } from 'react'
import { Mic } from 'lucide-react'
import type { SpeechModelManifest, VoiceSettings } from '#shared/speech/speech-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useVoiceMicrophoneTest } from './use-voice-microphone-test'
import { VoiceMicrophoneTestPanel } from './VoiceMicrophoneTestPanel'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import {
  buildVoiceMicrophoneSelectOptions,
  microphoneDeviceIdFromSelectValue,
  resolveMicrophoneDevice
} from '@/components/dictation/microphone-devices'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import { useVoiceMicrophoneDevices } from './use-voice-microphone-devices'
import { speechModelLabel } from './speech-model-label'
import { microphoneAccessErrorMessage } from './microphone-access-error'
import { useMicrophoneAccess } from './use-microphone-access'

type VoiceMicrophoneSettingProps = {
  voiceSettings: VoiceSettings
  /** The selected model when it is ready, so the mic test can show what it heard. */
  readyModel?: SpeechModelManifest
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

export function VoiceMicrophoneSetting({
  voiceSettings,
  readyModel,
  onUpdateVoiceSettings
}: VoiceMicrophoneSettingProps): React.JSX.Element {
  const t = useTranslate()
  const test = useVoiceMicrophoneTest(voiceSettings, readyModel)
  // Keeps the test's model load and microphone from competing with a live dictation.
  const dictationActive = useAppStoreKey(
    'dictationState',
    (dictationState) => dictationState !== 'idle'
  )
  const languageRevision = useUiLanguageRevision()
  // Rescan when dictation enables because permission and real device labels may arrive with that toggle.
  const { devices, devicesKnown, refreshDevices } = useVoiceMicrophoneDevices(voiceSettings.enabled)
  const access = useMicrophoneAccess(refreshDevices)

  const { options, selectedValue } = useMemo(
    () =>
      buildVoiceMicrophoneSelectOptions({
        devices,
        devicesKnown,
        preferredDeviceId: voiceSettings.microphoneDeviceId,
        preferredDeviceLabel: voiceSettings.microphoneDeviceLabel,
        systemDefaultLabel: t(
          'auto.components.settings.VoiceMicrophoneSetting.systemDefault',
          'System default'
        ),
        unavailableSuffix: t(
          'auto.components.settings.VoiceMicrophoneSetting.unavailable',
          'unavailable'
        )
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
    [
      devices,
      devicesKnown,
      voiceSettings.microphoneDeviceId,
      voiceSettings.microphoneDeviceLabel,
      languageRevision,
      t
    ]
  )

  const showAccessHint = voiceSettings.enabled && devices.length === 0
  const microphoneMissing =
    voiceSettings.enabled &&
    resolveMicrophoneDevice({
      devices: devicesKnown ? devices : null,
      preferredDeviceId: voiceSettings.microphoneDeviceId,
      preferredDeviceLabel: voiceSettings.microphoneDeviceLabel
    }).kind === 'missing'

  const testBusy = ['starting', 'recording', 'playing'].includes(test.phase.kind)

  return (
    <div data-settings-row="" className="space-y-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-44 space-y-1">
          <Label>{t('components.settings.voice.input.title', 'Input')}</Label>
          <p
            className={cn(
              'text-xs',
              microphoneMissing ? 'text-status-warning-text' : 'text-muted-foreground'
            )}
          >
            {microphoneMissing
              ? t(
                  'components.settings.voice.input.missing',
                  '{{microphone}} isn’t connected. Using the system default until it’s back.',
                  {
                    microphone:
                      voiceSettings.microphoneDeviceLabel ||
                      t('components.settings.voice.setup.savedMicrophone', 'Your microphone')
                  }
                )
              : t(
                  'components.settings.voice.input.description',
                  'Follows your system setting unless you pick one.'
                )}
          </p>
          {access.statusRegion}
          {showAccessHint && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {access.accessError ? (
                <p className="text-xs text-destructive" role="alert">
                  {access.accessError}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.VoiceMicrophoneSetting.accessHint',
                    'Allow microphone access to list input devices.'
                  )}
                </p>
              )}
              <Button
                variant="outline"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={access.accessPending}
                onClick={() => void access.requestAccess()}
              >
                {t('auto.components.settings.VoiceMicrophoneSetting.allowAccess', 'Allow access')}
              </Button>
            </div>
          )}
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <Select
            value={selectedValue}
            disabled={!voiceSettings.enabled}
            onOpenChange={(open) => {
              if (open) {
                void refreshDevices()
              }
            }}
            onValueChange={(value) => {
              const deviceId = microphoneDeviceIdFromSelectValue(value)
              if (!deviceId) {
                onUpdateVoiceSettings({
                  microphoneDeviceId: null,
                  microphoneDeviceLabel: null
                })
                return
              }
              const match = devices.find((device) => device.deviceId === deviceId)
              onUpdateVoiceSettings({
                microphoneDeviceId: deviceId,
                microphoneDeviceLabel: match?.label ?? voiceSettings.microphoneDeviceLabel
              })
            }}
          >
            <SelectTrigger
              size="xs"
              className="max-w-full min-w-[min(100%,13rem)] h-auto! text-left whitespace-normal wrap-anywhere"
              aria-label={t('auto.components.settings.VoiceMicrophoneSetting.label', 'Microphone')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value} className="text-xs">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="xs"
            className="shrink-0"
            disabled={testBusy || dictationActive}
            onClick={() => void test.start()}
          >
            <Mic />
            {t('components.settings.voice.micTest.test', 'Test')}
          </Button>
        </div>
      </div>
      <VoiceMicrophoneTestPanel
        phase={test.phase}
        heard={test.heard}
        level={test.meter.level}
        modelLabel={readyModel ? speechModelLabel(readyModel, t) : undefined}
        microphoneError={microphoneAccessErrorMessage}
        onStop={test.stopRecording}
        onSkip={test.skipPlayback}
        onPlayAgain={test.play}
        onTestAgain={() => void test.start()}
      />
    </div>
  )
}
