import { useId } from 'react'
import type {
  SpeechModelManifest,
  SpeechModelState,
  VoiceSettings
} from '../../../../../shared/speech/speech-types'
import {
  dictationShortcutMode,
  dictationShortcutModeSettings,
  type DictationShortcutMode
} from '../../../../../shared/speech/dictation/dictation-shortcut-mode'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useShortcutKeyDetails, useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { localizeUnassignedDisplay } from '@/i18n/unassigned-label'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Switch } from '../../ui/switch'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SettingsGroup, SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { isSpeechModelDownloading } from './voice-speech-model-rows'
import { speechModelLabel } from './speech-model-label'
import { VOICE_SETTING_ANCHORS } from './voice-pane-search'
import { appStoreActions } from '@/store/actions'

type VoiceDictationSettingsProps = {
  voiceSettings: VoiceSettings
  /** False until main sends the catalog; the status waits so it never claims there is no model. */
  catalogLoaded: boolean
  selectedModel: SpeechModelManifest | undefined
  selectedState: SpeechModelState | undefined
  permissionStatus?: React.ReactNode
  permissionPending: boolean
  onToggleVoiceDictation: () => void
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

/** What the Dictation switch row says: what to do next, or how to dictate. */
function dictationStatus(
  { voiceSettings, selectedModel, selectedState }: VoiceDictationSettingsProps,
  shortcut: string,
  t: Translate
): string {
  const model = selectedModel ? speechModelLabel(selectedModel, t) : ''
  if (selectedModel && selectedState?.needsUpdate) {
    return t(
      'components.settings.voice.dictation.needsUpdate',
      'Update {{model}} below to keep dictating.',
      {
        model
      }
    )
  }
  if (isSpeechModelDownloading(selectedState)) {
    return t(
      'components.settings.voice.dictation.downloading',
      'Works once {{model}} finishes downloading.',
      { model }
    )
  }
  if (!selectedModel || selectedState?.status !== 'ready') {
    return t(
      'components.settings.voice.dictation.noModel',
      'Download a local speech model to keep audio on this computer.'
    )
  }
  return voiceSettings.enabled
    ? t('components.settings.voice.dictation.ready', 'Press {{shortcut}} in any pane.', {
        shortcut
      })
    : t(
        'components.settings.voice.dictation.off',
        'Turn on to dictate with {{shortcut}} in any pane.',
        {
          shortcut
        }
      )
}

export function VoiceDictationSettings(props: VoiceDictationSettingsProps): React.JSX.Element {
  const { voiceSettings, permissionPending, onToggleVoiceDictation, onUpdateVoiceSettings } = props
  const t = useTranslate()
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const shortcut = localizeUnassignedDisplay(useShortcutLabel('voice.dictation'))
  const shortcutKeys = useShortcutKeyDetails('voice.dictation')
  const mode = dictationShortcutMode(voiceSettings)
  const nativeAudioId = useId()
  const nativeAudioDescriptionId = `${nativeAudioId}-description`
  const speedLabelId = useId()
  const maxSpeedLabelId = useId()
  const audioSpeed = voiceSettings.nativeAudioSpeed ?? 'auto'
  const speedDescriptionId = useId()
  const trimSilenceId = useId()
  const locale = useIntlLocale()
  const dictationLabel = t('components.settings.voice.dictation.label', 'Dictation')
  const modeLabel = t('components.settings.voice.mode.label', 'Mode')
  const modeDescription = {
    auto: t(
      'components.settings.voice.mode.auto',
      'Tap {{shortcut}} to start and stop, or hold it while you talk.',
      { shortcut }
    ),
    hold: t('components.settings.voice.mode.hold', 'Talk while you hold {{shortcut}}.', {
      shortcut
    }),
    toggle: t(
      'components.settings.voice.mode.toggle',
      'Press {{shortcut}} to start, and again to stop.',
      { shortcut }
    )
  }[mode]

  return (
    <SettingsGroup>
      <SettingsRow
        label={dictationLabel}
        description={
          <>
            {props.catalogLoaded ? dictationStatus(props, shortcut, t) : null}
            {props.permissionStatus}
          </>
        }
        control={
          <Switch
            checked={voiceSettings.enabled}
            aria-label={dictationLabel}
            aria-busy={permissionPending}
            disabled={permissionPending}
            onCheckedChange={onToggleVoiceDictation}
            className="disabled:cursor-wait disabled:opacity-70"
          />
        }
      />
      <SettingsRow
        label={t('components.settings.voice.input.shortcut', 'Shortcut')}
        control={
          <div className="flex items-center gap-2">
            <ShortcutKeyCombo keys={shortcutKeys.keys} doubleTap={shortcutKeys.doubleTap} />
            <Button
              variant="ghost"
              size="xs"
              onClick={() => openSettingsTarget({ pane: 'shortcuts', repoId: null })}
            >
              {t('components.settings.voice.input.changeShortcut', 'Change')}
            </Button>
          </div>
        }
      />
      <SettingsRow
        id={VOICE_SETTING_ANCHORS.mode}
        label={modeLabel}
        description={modeDescription}
        control={
          <SettingsSegmentedControl<DictationShortcutMode>
            size="sm"
            value={mode}
            onChange={(next) => onUpdateVoiceSettings(dictationShortcutModeSettings(next))}
            ariaLabel={t('auto.components.settings.VoicePane.ba4a900d1d', 'Dictation Mode')}
            options={[
              {
                value: 'auto',
                label: t('auto.components.settings.VoicePane.dictationModeAuto', 'Auto')
              },
              { value: 'hold', label: t('auto.components.settings.VoicePane.174da92062', 'Hold') },
              {
                value: 'toggle',
                label: t('auto.components.settings.VoicePane.118b3c2dee', 'Toggle')
              }
            ]}
          />
        }
      />
      <SettingsRow
        id={VOICE_SETTING_ANCHORS.nativeAudio}
        htmlFor={nativeAudioId}
        label={t('components.settings.voice.dictation.nativeAudioLabel', 'Prefer native audio')}
        descriptionId={nativeAudioDescriptionId}
        description={t(
          'components.settings.voice.dictation.nativeAudioDescription',
          'In supported Codex chats, stopping dictation sends the recording directly to Codex. You can adjust the audio speed and shorten long pauses. Elsewhere, dictation produces text.'
        )}
        control={
          <Checkbox
            id={nativeAudioId}
            aria-describedby={nativeAudioDescriptionId}
            checked={voiceSettings.preferNativeAudio === true}
            onCheckedChange={(checked) =>
              onUpdateVoiceSettings({ preferNativeAudio: checked === true })
            }
          />
        }
      />
      {voiceSettings.preferNativeAudio && (
        <SettingsGroupNestedRows>
          <SettingsRow
            labelId={speedLabelId}
            label={t('components.settings.voice.dictation.nativeAudioSpeed', 'Audio speed')}
            descriptionId={speedDescriptionId}
            description={t(
              'components.settings.voice.dictation.nativeAudioSpeedDescription',
              'Auto adjusts to your speaking pace. Higher speeds may reduce accuracy.'
            )}
            control={
              <SettingsSegmentedControl<NonNullable<VoiceSettings['nativeAudioSpeed']>>
                size="sm"
                ariaLabelledBy={speedLabelId}
                ariaDescribedBy={speedDescriptionId}
                wrap
                value={audioSpeed}
                onChange={(nativeAudioSpeed) => onUpdateVoiceSettings({ nativeAudioSpeed })}
                options={[
                  {
                    value: 'auto',
                    label: t('components.settings.voice.dictation.nativeAudioAuto', 'Auto')
                  },
                  ...([1, 1.5, 2, 2.5] as const).map((value) => ({
                    value,
                    label: `${value.toLocaleString(locale)}×`
                  }))
                ]}
              />
            }
          />
          {audioSpeed === 'auto' && (
            <SettingsRow
              labelId={maxSpeedLabelId}
              label={t('components.settings.voice.dictation.nativeAudioMaxSpeed', 'Maximum speed')}
              control={
                <SettingsSegmentedControl<NonNullable<VoiceSettings['nativeAudioMaxSpeed']>>
                  size="sm"
                  ariaLabelledBy={maxSpeedLabelId}
                  value={voiceSettings.nativeAudioMaxSpeed ?? 1.5}
                  onChange={(nativeAudioMaxSpeed) => onUpdateVoiceSettings({ nativeAudioMaxSpeed })}
                  options={([1.5, 2, 2.5] as const).map((value) => ({
                    value,
                    label: `${value.toLocaleString(locale)}×`
                  }))}
                />
              }
            />
          )}
          <SettingsRow
            htmlFor={trimSilenceId}
            label={t(
              'components.settings.voice.dictation.trimNativeAudioSilence',
              'Shorten long pauses'
            )}
            control={
              <Checkbox
                id={trimSilenceId}
                checked={voiceSettings.trimNativeAudioSilence ?? true}
                onCheckedChange={(checked) =>
                  onUpdateVoiceSettings({ trimNativeAudioSilence: checked === true })
                }
              />
            }
          />
        </SettingsGroupNestedRows>
      )}
    </SettingsGroup>
  )
}
