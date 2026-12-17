import { useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { OpenAiTranscriptionKeyDialog } from './OpenAiTranscriptionKeyDialog'
import { OpenAiCompatibleProviderDialog } from './OpenAiCompatibleProviderDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'
import {
  handleVoiceDictationToggle,
  voiceDictationPermissionToasts
} from './voice-dictation-toggle'
import { VoiceWordsSettings } from './VoiceWordsSettings'
import { VoiceCleanupSettings } from './VoiceCleanupSettings'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { VoiceInputSettings } from './VoiceInputSettings'
import { isSpeechModelDownloading } from './voice-speech-model-rows'
import { VoiceDictationSettings } from './VoiceDictationSettings'
import { startSpeechModelDownload } from './speech-model-download'
import { VoiceModelUnloadSetting } from './VoiceModelUnloadSetting'
import { VoiceSpeechModelSection } from './VoiceSpeechModelSection'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { VoiceSpeechGpuSetting } from './VoiceSpeechGpuSetting'
import { useTranslate } from '@/i18n/use-translate'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { speechModelRatingLanguage } from '../../../../../shared/speech/models/speech-model-quality'
import {
  favorsAccurateSpeechModel,
  suggestSpeechModel
} from '../../../../../shared/speech/models/speech-model-suggestion'
import { appStoreActions } from '@/store/actions'
import { useVoiceCloudCredentials } from './use-voice-cloud-credentials'

type VoicePaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
}

export function VoicePane({
  settings,
  updateSettings,
  writeSourceControlAiSettings
}: VoicePaneProps): React.JSX.Element {
  const t = useTranslate()
  // Keep fallback identity stable so parent renders cannot repeat fetch effects.
  const [defaultVoiceSettings] = useState(getDefaultVoiceSettings)
  const voiceSettings = settings.voice ?? defaultVoiceSettings
  const modelStates = useAppStoreKey('modelStates')
  const refreshModelStates = appStoreActions.refreshModelStates
  const markFeatureTipsSeen = appStoreActions.markFeatureTipsSeen
  const systemLanguageTag = useLanguageReadiness((s) => s.detection?.detectedTag)
  // null until main answers, so the status and list never show a state the catalog would contradict.
  const [loadedCatalog, setCatalog] = useState<SpeechModelManifest[] | null>(null)
  const catalog = loadedCatalog ?? []
  const [permissionPending, setPermissionPending] = useState(false)
  const mountedRef = useRef(true)
  // Merge async whole-object writes into committed current settings; render snapshots could undo toggles changed during IPC and disable the microphone picker.
  const voiceSettingsRef = useRef(voiceSettings)
  useEffect(() => {
    voiceSettingsRef.current = voiceSettings
  }, [voiceSettings])

  const handlePaneRef = useCallback((node: HTMLDivElement | null): void => {
    mountedRef.current = node !== null
  }, [])

  const updateVoiceSettings = useCallback(
    (updates: Partial<VoiceSettings>): void => {
      updateSettings({
        voice: {
          ...voiceSettingsRef.current,
          ...updates
        }
      })
    },
    [updateSettings]
  )

  useEffect(() => {
    let cancelled = false
    void refreshModelStates()
    void window.api.speech
      .getCatalog()
      .then((nextCatalog) => {
        if (!cancelled) {
          setCatalog(nextCatalog)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshModelStates])

  useEffect(() => {
    const cleanup = window.api.speech.onDownloadProgress(() => {
      void refreshModelStates()
    })
    return cleanup
  }, [refreshModelStates])

  const toggleVoiceDictation = async (alongside?: Partial<VoiceSettings>): Promise<void> => {
    await handleVoiceDictationToggle({
      voiceEnabled: voiceSettings.enabled,
      markFeatureTipsSeen,
      updateVoiceSettings: (updates) => updateVoiceSettings({ ...alongside, ...updates }),
      requestMicrophonePermission: () =>
        window.api.developerPermissions.request({ id: 'microphone' }),
      setPermissionPending,
      isMounted: () => mountedRef.current,
      ...voiceDictationPermissionToasts
    })
  }

  const selectedModel = catalog.find((m) => m.id === voiceSettings.sttModel)
  const compatibleModel = catalog.find((m) => m.provider === 'openai-compatible')
  const compatibleConfigured =
    compatibleModel !== undefined &&
    modelStates.some((s) => s.id === compatibleModel.id && s.status === 'ready')

  const cloud = useVoiceCloudCredentials({
    catalog,
    selectedModel,
    voiceSettings,
    updateVoiceSettings,
    refreshModelStates
  })

  const selectedState = modelStates.find((s) => s.id === voiceSettings.sttModel)
  const ratingLanguage =
    speechModelRatingLanguage(
      voiceSettings.dictationLanguage,
      systemLanguageTag ?? undefined,
      settings.uiLanguage
    ) ?? 'en'
  const platform = window.api.platform?.get()
  const suggestedModel = suggestSpeechModel(catalog, ratingLanguage, {
    selectedModelId: voiceSettings.sttModel,
    favorAccuracy: favorsAccurateSpeechModel(platform, voiceSettings.speechGpu)
  })

  const setUpDictation = (): void => {
    if (!suggestedModel) {
      return
    }
    // Select and download first, so the download runs while the OS asks for the microphone.
    const selection = { sttModel: suggestedModel.id }
    updateVoiceSettings(selection)
    startSpeechModelDownload(suggestedModel.id, refreshModelStates)
    if (!voiceSettings.enabled) {
      // The enable write repeats the selection: it can land before the first write's reply refreshes the ref.
      void toggleVoiceDictation(selection)
    }
  }

  // Recommend a model only while dictation has none to use or already on its way.
  const setUpModelId =
    selectedState?.status === 'ready' ||
    selectedState?.needsUpdate ||
    isSpeechModelDownloading(selectedState)
      ? undefined
      : suggestedModel?.id

  return (
    <div ref={handlePaneRef} className="flex flex-col gap-10">
      <VoiceDictationSettings
        voiceSettings={voiceSettings}
        catalogLoaded={loadedCatalog !== null}
        selectedModel={selectedModel}
        selectedState={selectedState}
        permissionPending={permissionPending}
        onToggleVoiceDictation={() => void toggleVoiceDictation()}
        onUpdateVoiceSettings={updateVoiceSettings}
      />

      {loadedCatalog ? (
        <VoiceSpeechModelSection
          voiceSettings={voiceSettings}
          catalog={catalog}
          modelStates={modelStates}
          ratingLanguage={ratingLanguage}
          setUpModelId={setUpModelId}
          setUpPending={permissionPending}
          onSetUp={setUpDictation}
          onUpdateVoiceSettings={updateVoiceSettings}
          onOpenCloudSetup={cloud.openCloudSetup}
          onRefreshModelStates={refreshModelStates}
          cloudSettings={
            <>
              {voiceSettings.openAiApiKeyConfigured ? (
                <OpenAiTranscriptionSettingsRow
                  configured
                  protection={cloud.openAiKeyProtection}
                  disabled={cloud.apiKeyPending}
                  onConfigure={() => cloud.openKeyDialog('openai', null)}
                  onClear={() => void cloud.updateCloudApiKey('openai', 'clear')}
                />
              ) : null}
              {cloud.sonioxConfigured ? (
                <OpenAiTranscriptionSettingsRow
                  variant="soniox"
                  configured
                  protection={cloud.sonioxKeyProtection}
                  disabled={cloud.apiKeyPending}
                  onConfigure={() => cloud.openKeyDialog('soniox', null)}
                  onClear={() => void cloud.updateCloudApiKey('soniox', 'clear')}
                />
              ) : null}
              {compatibleConfigured ? (
                <OpenAiTranscriptionSettingsRow
                  variant="compatible"
                  configured
                  disabled={false}
                  onConfigure={() => cloud.openCompatibleDialog(null)}
                  onClear={() => void cloud.removeCompatibleProvider()}
                />
              ) : null}
            </>
          }
        />
      ) : null}

      <VoiceInputSettings
        voiceSettings={voiceSettings}
        readyModel={selectedState?.status === 'ready' ? selectedModel : undefined}
        onUpdateVoiceSettings={updateVoiceSettings}
      />

      <VoiceWordsSettings
        voiceSettings={voiceSettings}
        onUpdateVoiceSettings={updateVoiceSettings}
      />

      <VoiceCleanupSettings
        settings={settings}
        voiceSettings={voiceSettings}
        onUpdateVoiceSettings={updateVoiceSettings}
        writeSourceControlAiSettings={writeSourceControlAiSettings}
      />

      <SettingsGroup title={t('components.settings.voice.advanced.title', 'Advanced')}>
        <VoiceSpeechGpuSetting
          voiceSettings={voiceSettings}
          onUpdateVoiceSettings={updateVoiceSettings}
        />
        <VoiceModelUnloadSetting
          voiceSettings={voiceSettings}
          selectedModel={selectedModel}
          onUpdateVoiceSettings={updateVoiceSettings}
        />
      </SettingsGroup>

      <OpenAiCompatibleProviderDialog
        open={cloud.compatibleDialogOpen}
        onOpenChange={cloud.handleCompatibleOpenChange}
        onSaved={cloud.handleCompatibleSaved}
      />

      <OpenAiTranscriptionKeyDialog
        provider={cloud.keyDialogProvider ?? 'openai'}
        open={cloud.keyDialogProvider !== null}
        configured={
          cloud.keyDialogProvider === 'soniox'
            ? cloud.sonioxConfigured
            : voiceSettings.openAiApiKeyConfigured
        }
        apiKeyDraft={cloud.apiKeyDraft}
        pending={cloud.apiKeyPending}
        onOpenChange={(open) => !open && !cloud.apiKeyPending && cloud.setKeyDialogProvider(null)}
        onApiKeyDraftChange={cloud.setApiKeyDraft}
        onSave={() =>
          cloud.keyDialogProvider && void cloud.updateCloudApiKey(cloud.keyDialogProvider, 'save')
        }
        onClear={() =>
          cloud.keyDialogProvider && void cloud.updateCloudApiKey(cloud.keyDialogProvider, 'clear')
        }
      />
    </div>
  )
}
