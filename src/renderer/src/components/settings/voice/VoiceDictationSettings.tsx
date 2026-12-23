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
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { localizeUnassignedDisplay } from '@/i18n/unassigned-label'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { isSpeechModelDownloading } from './voice-speech-model-rows'
import { speechModelLabel } from './speech-model-label'
import { VOICE_SETTING_ANCHORS } from './voice-pane-search'
import { appStoreActions } from '@/store/actions'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useGlobalShortcutStatus } from '@/lib/keyboard/global-shortcuts'
import { isShortcutManagedByDesktop } from '../../../../../shared/global-shortcuts/desktop-managed-shortcuts'
import { DesktopShortcutSettingRow } from '../shortcuts/DesktopShortcutSettingRow'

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
  const orcaShortcut = localizeUnassignedDisplay(useShortcutLabel('voice.dictation'))
  const shortcutKeys = useShortcutKeyDetails('voice.dictation')
  const offersDesktopShortcut = getRendererAppPlatform() === 'linux' && !isWebClientLocation()
  const desktopManaged =
    offersDesktopShortcut &&
    isShortcutManagedByDesktop('voice.dictation', { voice: voiceSettings }, 'linux')
  const desktopStatus = useGlobalShortcutStatus('voice.dictation', desktopManaged)
  // While the desktop owns the key, every hint names the key it reports.
  const shortcut = desktopManaged
    ? (desktopStatus?.state === 'registered' && desktopStatus.trigger) ||
      t('components.settings.voice.outsideOrca.desktopKey', 'the desktop shortcut')
    : orcaShortcut
  const outsideOrcaLabel = t(
    'components.settings.voice.outsideOrca.label',
    'Use dictation shortcut outside Orca'
  )
  const mode = dictationShortcutMode(voiceSettings)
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
      {desktopManaged ? null : (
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
      )}
      {offersDesktopShortcut ? (
        <DesktopShortcutSettingRow
          id={VOICE_SETTING_ANCHORS.outsideOrca}
          label={outsideOrcaLabel}
          description={t(
            'components.settings.voice.outsideOrca.description',
            'Press {{shortcut}} while another app is in front. The text goes to the text field focused in Orca, or to the clipboard if none is focused.',
            { shortcut }
          )}
          checked={voiceSettings.dictationShortcutOutsideOrca === true}
          // Without dictation the desktop would get a key that does nothing; turning it off stays possible.
          disabled={!voiceSettings.enabled && voiceSettings.dictationShortcutOutsideOrca !== true}
          onCheckedChange={(checked) =>
            onUpdateVoiceSettings({ dictationShortcutOutsideOrca: checked })
          }
          status={desktopStatus}
        />
      ) : null}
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
    </SettingsGroup>
  )
}
