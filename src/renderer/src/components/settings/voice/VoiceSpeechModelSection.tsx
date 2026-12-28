import { useState } from 'react'
import { toast } from 'sonner'
import type {
  SpeechModelManifest,
  SpeechModelState,
  VoiceSettings
} from '../../../../../shared/speech/speech-types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SETTINGS_GROUP_BLEED_CLASS, SettingsGroup } from '../section-layout/SettingsGroup'
import {
  speechModelTab,
  voiceSpeechModelRows,
  type VoiceSpeechModelTab
} from './voice-speech-model-rows'
import {
  SPEECH_MODEL_GRID_COLUMNS,
  SPEECH_MODEL_WIDE_ONLY,
  VoiceSpeechModelRow
} from './VoiceSpeechModelRow'
import { VoiceDictationLanguageSetting } from './VoiceDictationLanguageSetting'
import { VOICE_SETTING_ANCHORS } from './voice-pane-search'
import { cancelSpeechModelDownload, startSpeechModelDownload } from './speech-model-download'

type VoiceSpeechModelSectionProps = {
  voiceSettings: VoiceSettings
  catalog: SpeechModelManifest[]
  modelStates: SpeechModelState[]
  /** The language quality is rated for. */
  ratingLanguage: string
  /** The model to set up, tagged Recommended, while dictation has no usable model. */
  setUpModelId: string | undefined
  setUpPending: boolean
  /** The team allows only models that run on this computer. */
  cloudBlocked: boolean
  onSetUp: (modelId: string) => void
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
  onOpenCloudSetup: (modelId: string) => void
  onRefreshModelStates: () => void
  /** Provider rows (API keys, base URL), shown under the cloud models or while the team blocks them. */
  cloudSettings: React.ReactNode
}

export function VoiceSpeechModelSection({
  voiceSettings,
  catalog,
  modelStates,
  ratingLanguage,
  setUpModelId,
  setUpPending,
  cloudBlocked,
  onSetUp,
  onUpdateVoiceSettings,
  onOpenCloudSetup,
  onRefreshModelStates,
  cloudSettings
}: VoiceSpeechModelSectionProps): React.JSX.Element {
  const t = useTranslate()
  const selectedModel = catalog.find((m) => m.id === voiceSettings.sttModel)
  const [chosenTab, setTab] = useState<VoiceSpeechModelTab | null>(null)
  // While a model is recommended, open on the tab that shows it.
  const tab = cloudBlocked
    ? 'local'
    : (chosenTab ?? (selectedModel && !setUpModelId ? speechModelTab(selectedModel) : 'local'))
  const [pendingDeleteModelIds, setPendingDeleteModelIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const rows = voiceSpeechModelRows(catalog, modelStates, tab, ratingLanguage).filter(
    ({ manifest, state }) =>
      !manifest.hiddenByDefault ||
      manifest.id === voiceSettings.sttModel ||
      (state && state.status !== 'not-downloaded')
  )

  const setDeletePending = (modelId: string, pending: boolean): void =>
    setPendingDeleteModelIds((prev) => {
      const next = new Set(prev)
      if (pending) {
        next.add(modelId)
      } else {
        next.delete(modelId)
      }
      return next
    })

  const deleteModel = (modelId: string): void => {
    if (pendingDeleteModelIds.has(modelId)) {
      return
    }
    setDeletePending(modelId, true)
    void window.api.speech
      .deleteModel(modelId)
      .then(onRefreshModelStates)
      .catch(() =>
        toast.error(t('auto.components.settings.VoicePane.68de13f72c', 'Failed to delete model.'))
      )
      .finally(() => setDeletePending(modelId, false))
  }

  const title = t('auto.components.settings.VoicePane.c5ea32143e', 'Speech model')
  return (
    <SettingsGroup
      id={VOICE_SETTING_ANCHORS.speechModel}
      title={title}
      description={
        cloudBlocked
          ? t(
              'components.settings.voice.models.teamLocalOnly',
              'Cloud speech models and AI cleanup are turned off by your team.'
            )
          : undefined
      }
      action={
        cloudBlocked ? undefined : (
          <SettingsSegmentedControl
            size="sm"
            value={tab}
            onChange={setTab}
            ariaLabel={t('components.settings.voice.models.where', 'Where models run')}
            options={[
              {
                value: 'local',
                label: t('components.settings.voice.models.local', 'On this computer')
              },
              { value: 'cloud', label: t('components.settings.voice.models.cloud', 'Cloud') }
            ]}
          />
        )
      }
    >
      {/* Model rows span the card so the selected row's highlight reaches its edges. */}
      <div className={cn('@container', SETTINGS_GROUP_BLEED_CLASS)}>
        <div role="list" aria-label={title} className={SPEECH_MODEL_GRID_COLUMNS}>
          <div
            aria-hidden="true"
            data-settings-row=""
            className="col-span-full grid grid-cols-subgrid gap-x-3 px-5 py-2 text-xs text-muted-foreground"
          >
            <span>{t('components.settings.voice.models.columnModel', 'Model')}</span>
            <span className={SPEECH_MODEL_WIDE_ONLY}>
              {t('components.settings.voice.models.columnQuality', 'Quality')}
            </span>
            <span className={cn('text-right', SPEECH_MODEL_WIDE_ONLY)}>
              {tab === 'local' ? t('components.settings.voice.models.columnSize', 'Size') : null}
            </span>
          </div>
          {rows.map((row) => (
            <VoiceSpeechModelRow
              key={row.manifest.id}
              row={row}
              active={voiceSettings.sttModel === row.manifest.id}
              recommended={setUpModelId === row.manifest.id}
              setUpPending={setUpPending}
              deletePending={pendingDeleteModelIds.has(row.manifest.id)}
              onUse={(modelId) => onUpdateVoiceSettings({ sttModel: modelId })}
              onDownload={(modelId) =>
                voiceSettings.sttModel
                  ? startSpeechModelDownload(modelId, onRefreshModelStates)
                  : onSetUp(modelId)
              }
              onCancelDownload={(modelId) =>
                cancelSpeechModelDownload(modelId, onRefreshModelStates)
              }
              onDelete={deleteModel}
              onSetUpCloud={onOpenCloudSetup}
              onSetUp={() => onSetUp(row.manifest.id)}
            />
          ))}
        </div>
      </div>
      {tab === 'cloud' || cloudBlocked ? cloudSettings : null}
      <VoiceDictationLanguageSetting
        voiceSettings={voiceSettings}
        selectedModel={selectedModel}
        onUpdateVoiceSettings={onUpdateVoiceSettings}
      />
    </SettingsGroup>
  )
}
