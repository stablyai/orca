import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import { toast } from 'sonner'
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
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { speechModelRatingLanguage } from '../../../../../shared/speech/models/speech-model-quality'
import {
  favorsAccurateSpeechModel,
  suggestSpeechModel
} from '../../../../../shared/speech/models/speech-model-suggestion'
import { appStoreActions } from '@/store/actions'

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
  const [keyDialogProvider, setKeyDialogProvider] = useState<'openai' | 'soniox' | null>(null)
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [apiKeyPending, setApiKeyPending] = useState(false)
  const [openAiKeyProtection, setOpenAiKeyProtection] = useState<SecretAtRestProtection | null>(
    null
  )
  const [sonioxConfigured, setSonioxConfigured] = useState(false)
  const [sonioxKeyProtection, setSonioxKeyProtection] = useState<SecretAtRestProtection | null>(
    null
  )
  const [pendingCloudModelId, setPendingCloudModelId] = useState<string | null>(null)
  const [compatibleDialogOpen, setCompatibleDialogOpen] = useState(false)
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
    refreshModelStates()
    void window.api.speech
      .getCatalog()
      .then((nextCatalog) => {
        if (!cancelled) {
          setCatalog(nextCatalog)
        }
      })
      .catch(() => {})
    void window.api.speech
      .getOpenAiApiKeyStatus()
      .then((status) => {
        if (cancelled) {
          return
        }
        setOpenAiKeyProtection(status.protection)
        if (status.configured !== voiceSettings.openAiApiKeyConfigured) {
          updateVoiceSettings({ openAiApiKeyConfigured: status.configured })
          refreshModelStates()
        }
      })
      .catch(() => {})
    void window.api.speech
      .getSonioxApiKeyStatus()
      .then((status) => {
        if (cancelled || !status) {
          return
        }
        setSonioxConfigured(status.configured)
        setSonioxKeyProtection(status.protection)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshModelStates, updateVoiceSettings, voiceSettings.openAiApiKeyConfigured])

  useEffect(() => {
    const cleanup = window.api.speech.onDownloadProgress(() => {
      refreshModelStates()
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

  const openKeyDialog = (provider: 'openai' | 'soniox', modelId: string | null = null): void => {
    setPendingCloudModelId(modelId)
    setApiKeyDraft('')
    setKeyDialogProvider(provider)
  }

  const openCompatibleDialog = (modelId: string | null): void => {
    setPendingCloudModelId(modelId)
    setCompatibleDialogOpen(true)
  }

  const openCloudSetup = (modelId: string): void => {
    const provider = catalog.find((m) => m.id === modelId)?.provider
    if (provider === 'openai-compatible') {
      openCompatibleDialog(modelId)
    } else if (provider === 'soniox') {
      openKeyDialog('soniox', modelId)
    } else {
      openKeyDialog('openai', modelId)
    }
  }

  const handleCompatibleSaved = (): void => {
    if (pendingCloudModelId) {
      updateVoiceSettings({ sttModel: pendingCloudModelId })
    }
    setPendingCloudModelId(null)
    refreshModelStates()
  }

  const removeCompatibleProvider = async (): Promise<void> => {
    try {
      await window.api.speech.clearOpenAiCompatibleProvider()
      if (selectedModel?.provider === 'openai-compatible') {
        updateVoiceSettings({ sttModel: '' })
      }
      refreshModelStates()
    } catch (err) {
      toast.error(
        readIpcErrorMessage(err) ??
          t(
            'components.settings.voice.openAiCompatible.updateFailed',
            'Could not update the provider'
          )
      )
    }
  }

  const updateCloudApiKey = async (
    provider: 'openai' | 'soniox',
    mode: 'save' | 'clear'
  ): Promise<void> => {
    setApiKeyPending(true)
    const isSoniox = provider === 'soniox'
    const targetModelId = pendingCloudModelId
    try {
      if (mode === 'save') {
        if (isSoniox) {
          const result = await window.api.speech.saveSonioxApiKey(apiKeyDraft)
          if (!result) {
            toast.error(
              t('components.settings.voice.soniox.saveFailed', 'Failed to save Soniox API key')
            )
            return
          }
          setSonioxConfigured(result.configured)
          setSonioxKeyProtection(result.protection)
          if (targetModelId) {
            updateVoiceSettings({ sttModel: targetModelId })
          }
        } else {
          await window.api.speech.saveOpenAiApiKey(apiKeyDraft)
          updateVoiceSettings({
            openAiApiKeyConfigured: true,
            sttModel: targetModelId ?? voiceSettingsRef.current.sttModel
          })
        }
      } else {
        if (isSoniox) {
          await window.api.speech.clearSonioxApiKey()
          setSonioxConfigured(false)
          setSonioxKeyProtection(null)
        } else {
          await window.api.speech.clearOpenAiApiKey()
        }
        const clearsSelection =
          catalog.find((m) => m.id === voiceSettingsRef.current.sttModel)?.provider === provider
        if (!isSoniox || clearsSelection) {
          updateVoiceSettings({
            ...(!isSoniox ? { openAiApiKeyConfigured: false } : {}),
            ...(clearsSelection ? { sttModel: '' } : {})
          })
        }
      }
      await refreshModelStates()
      setKeyDialogProvider((current) => (current === provider ? null : current))
      setApiKeyDraft('')
      setPendingCloudModelId((current) => (current === targetModelId ? null : current))
      toast.success(
        mode === 'save'
          ? isSoniox
            ? t('components.settings.voice.soniox.keySaved', 'Soniox API key saved')
            : t('auto.components.settings.VoicePane.506df81ba6', 'OpenAI API key saved')
          : isSoniox
            ? t('components.settings.voice.soniox.keyCleared', 'Soniox API key cleared')
            : t('auto.components.settings.VoicePane.37aba8bb63', 'OpenAI API key cleared')
      )
    } catch (err) {
      toast.error(
        readIpcErrorMessage(err) ??
          (mode === 'save'
            ? isSoniox
              ? t('components.settings.voice.soniox.saveFailed', 'Failed to save Soniox API key')
              : t('auto.components.settings.VoicePane.8572bbb537', 'Failed to save OpenAI API key')
            : isSoniox
              ? t('components.settings.voice.soniox.clearFailed', 'Failed to clear Soniox API key')
              : t(
                  'auto.components.settings.VoicePane.62d2a84d31',
                  'Failed to clear OpenAI API key'
                ))
      )
    } finally {
      if (mountedRef.current) {
        setApiKeyPending(false)
      }
    }
  }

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
          onOpenCloudSetup={openCloudSetup}
          onRefreshModelStates={refreshModelStates}
          cloudSettings={
            <>
              {voiceSettings.openAiApiKeyConfigured ? (
                <OpenAiTranscriptionSettingsRow
                  configured
                  protection={openAiKeyProtection}
                  disabled={apiKeyPending}
                  onConfigure={() => openKeyDialog('openai', null)}
                  onClear={() => void updateCloudApiKey('openai', 'clear')}
                />
              ) : null}
              {sonioxConfigured ? (
                <OpenAiTranscriptionSettingsRow
                  variant="soniox"
                  configured
                  protection={sonioxKeyProtection}
                  disabled={apiKeyPending}
                  onConfigure={() => openKeyDialog('soniox', null)}
                  onClear={() => void updateCloudApiKey('soniox', 'clear')}
                />
              ) : null}
              {compatibleConfigured ? (
                <OpenAiTranscriptionSettingsRow
                  variant="compatible"
                  configured
                  disabled={false}
                  onConfigure={() => openCompatibleDialog(null)}
                  onClear={() => void removeCompatibleProvider()}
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
        open={compatibleDialogOpen}
        onOpenChange={setCompatibleDialogOpen}
        onSaved={handleCompatibleSaved}
      />

      <OpenAiTranscriptionKeyDialog
        provider={keyDialogProvider ?? 'openai'}
        open={keyDialogProvider !== null}
        configured={
          keyDialogProvider === 'soniox' ? sonioxConfigured : voiceSettings.openAiApiKeyConfigured
        }
        apiKeyDraft={apiKeyDraft}
        pending={apiKeyPending}
        onOpenChange={(open) => !open && !apiKeyPending && setKeyDialogProvider(null)}
        onApiKeyDraftChange={setApiKeyDraft}
        onSave={() => keyDialogProvider && void updateCloudApiKey(keyDialogProvider, 'save')}
        onClear={() => keyDialogProvider && void updateCloudApiKey(keyDialogProvider, 'clear')}
      />
    </div>
  )
}
