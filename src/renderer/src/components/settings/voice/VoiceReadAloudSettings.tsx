import { useMemo } from 'react'
import { Square, Volume2 } from 'lucide-react'
import type { VoiceSettings } from '#shared/speech/speech-types'
import {
  READ_ALOUD_RATE_MAX,
  READ_ALOUD_RATE_MIN,
  READ_ALOUD_RATE_STEP,
  clampReadAloudRate,
  findReadAloudVoice
} from '#shared/speech/read-aloud/read-aloud-voice'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Slider } from '../../ui/slider'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  readAloudSupported,
  startReadingAloud,
  stopReadingAloud,
  useReadingAloud
} from '@/lib/speech/read-aloud-player'
import { useSpeechSynthesisVoices } from '@/lib/speech/speech-synthesis-voices'
import { VOICE_READ_ALOUD_ANCHOR } from './voice-read-aloud-search'

const SYSTEM_DEFAULT_VALUE = '__system-default__'
const PREVIEW_SOURCE_ID = 'settings:read-aloud-preview'

type VoiceReadAloudSettingsProps = {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

function formatRate(rate: number): string {
  return `${rate.toFixed(1)}×`
}

export function VoiceReadAloudSettings({
  voiceSettings,
  onUpdateVoiceSettings
}: VoiceReadAloudSettingsProps): React.JSX.Element | null {
  const t = useTranslate()
  const { voices: installedVoices, known } = useSpeechSynthesisVoices()
  const voices = useMemo(
    () => installedVoices.filter((voice) => voice.localService),
    [installedVoices]
  )
  const previewing = useReadingAloud(PREVIEW_SOURCE_ID)
  const savedURI = voiceSettings.readAloudVoiceURI ?? null
  const savedName = voiceSettings.readAloudVoiceName ?? null
  const rate = clampReadAloudRate(voiceSettings.readAloudRate)
  const resolved = findReadAloudVoice(voices, savedURI, savedName)
  const noVoice = known && voices.length === 0
  const voiceMissing = savedURI !== null && known && resolved === null

  const sortedVoices = useMemo(
    () => [...voices].sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)),
    [voices]
  )

  if (!readAloudSupported()) {
    return null
  }

  // Keep the saved voice selectable while the list loads or after it's uninstalled.
  const selectedValue = resolved?.voiceURI ?? savedURI ?? SYSTEM_DEFAULT_VALUE
  const savedLabel = savedName ?? savedURI ?? ''

  const preview = (): void => {
    if (previewing) {
      stopReadingAloud()
      return
    }
    startReadingAloud(
      PREVIEW_SOURCE_ID,
      t('components.settings.voice.readAloud.previewText', 'This is how agent replies will sound.'),
      { voice: { voiceURI: savedURI, voiceName: savedName, rate } }
    )
  }

  return (
    <SettingsGroup
      id={VOICE_READ_ALOUD_ANCHOR}
      title={t('components.settings.voice.readAloud.title', 'Read aloud')}
      description={t(
        'components.settings.voice.readAloud.description',
        'How Orca reads agent replies when you press Read aloud.'
      )}
    >
      <div data-settings-row="" className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div className="min-w-0 grow basis-32 space-y-1">
          <Label>{t('components.settings.voice.readAloud.voiceLabel', 'Voice')}</Label>
          <p
            className={cn(
              'text-xs',
              noVoice || voiceMissing ? 'text-status-warning-text' : 'text-muted-foreground'
            )}
          >
            {noVoice
              ? t(
                  'components.settings.voice.readAloud.noVoice',
                  'Orca found no on-device voice. Add one in your system settings to use Read aloud.'
                )
              : voiceMissing
                ? t(
                    'components.settings.voice.readAloud.voiceMissing',
                    '{{voice}} isn’t installed. Using another voice on this device until it’s back.',
                    { voice: savedLabel }
                  )
                : t(
                    'components.settings.voice.readAloud.voiceDescription',
                    'Uses only voices on this device. If your system default needs the internet, Orca picks another one.'
                  )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Select
            value={selectedValue}
            onValueChange={(value) => {
              if (value === SYSTEM_DEFAULT_VALUE) {
                onUpdateVoiceSettings({ readAloudVoiceURI: null, readAloudVoiceName: null })
                return
              }
              const match = voices.find((voice) => voice.voiceURI === value)
              onUpdateVoiceSettings({
                readAloudVoiceURI: value,
                readAloudVoiceName: match?.name ?? savedName
              })
            }}
          >
            <SelectTrigger
              className="h-7 w-52 shrink-0"
              aria-label={t('components.settings.voice.readAloud.voiceLabel', 'Voice')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SYSTEM_DEFAULT_VALUE}>
                {t('components.settings.voice.readAloud.systemDefault', 'System default')}
              </SelectItem>
              {savedURI !== null && resolved === null ? (
                <SelectItem value={savedURI}>
                  {known
                    ? t(
                        'components.settings.voice.readAloud.voiceUnavailable',
                        '{{voice}} (unavailable)',
                        { voice: savedLabel }
                      )
                    : savedLabel}
                </SelectItem>
              ) : null}
              {sortedVoices.map((voice) => (
                <SelectItem key={voice.voiceURI} value={voice.voiceURI}>
                  {voice.lang ? `${voice.name} (${voice.lang})` : voice.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={noVoice && !previewing}
            onClick={preview}
          >
            {previewing ? <Square /> : <Volume2 />}
            {previewing
              ? t('components.settings.voice.readAloud.stopPreview', 'Stop')
              : t('components.settings.voice.readAloud.preview', 'Preview')}
          </Button>
        </div>
      </div>
      <SettingsRow
        label={t('components.settings.voice.readAloud.rateLabel', 'Speed')}
        description={t(
          'components.settings.voice.readAloud.rateDescription',
          'How fast replies are read.'
        )}
        control={
          <div className="flex w-52 items-center gap-3">
            <Slider
              min={READ_ALOUD_RATE_MIN}
              max={READ_ALOUD_RATE_MAX}
              step={READ_ALOUD_RATE_STEP}
              value={[rate]}
              thumbLabels={[t('components.settings.voice.readAloud.rateLabel', 'Speed')]}
              thumbValueLabels={[formatRate(rate)]}
              onValueChange={([next]) => {
                if (next !== undefined) {
                  onUpdateVoiceSettings({ readAloudRate: clampReadAloudRate(next) })
                }
              }}
            />
            <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
              {formatRate(rate)}
            </span>
          </div>
        }
      />
    </SettingsGroup>
  )
}
