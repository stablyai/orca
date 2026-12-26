import { useInlineSuccess } from '@/hooks/use-inline-success'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { OpenAiTranscriptionKeyDialog } from './OpenAiTranscriptionKeyDialog'
import { OpenAiCompatibleProviderDialog } from './OpenAiCompatibleProviderDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'
import { DeepgramTranscriptionKeySettings } from './DeepgramTranscriptionKeySettings'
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
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'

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
  const cloudBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)
  const catalog = (loadedCatalog ?? []).filter((m) => !cloudBlocked || m.provider === 'local')
  const permission = useInlineSuccess()
  const [permissionPending, setPermissionPending] = useState(false)
  const [openAiDialogOpen, setOpenAiDialogOpen] = useState(false)
  const [openAiApiKeyDraft, setOpenAiApiKeyDraft] = useState('')
  const [openAiKeyPending, setOpenAiKeyPending] = useState(false)
  const [openAiKeyProtection, setOpenAiKeyProtection] = useState<SecretAtRestProtection | null>(
    null
  )
  const [pendingCloudModelId, setPendingCloudModelId] = useState<string | null>(null)
  const [compatibleDialogOpen, setCompatibleDialogOpen] = useState(false)
  const [deepgramSetup, setDeepgramSetup] = useState<{ modelId: string | null } | null>(null)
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
      // The store publishes only after the write lands; later reads must already see this change.
      voiceSettingsRef.current = { ...voiceSettingsRef.current, ...updates }
      updateSettings({ voice: voiceSettingsRef.current })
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
    permission.clear()
    await handleVoiceDictationToggle({
      voiceEnabled: voiceSettings.enabled,
      markFeatureTipsSeen,
      updateVoiceSettings: (updates) => updateVoiceSettings({ ...alongside, ...updates }),
      requestMicrophonePermission: () =>
        window.api.developerPermissions.request({ id: 'microphone' }),
      setPermissionPending,
      isMounted: () => mountedRef.current,
      notifyPermissionGranted: () =>
        permission.confirm(
          t('auto.components.settings.VoicePane.cd9fe37556', 'Microphone permission granted')
        ),
      ...voiceDictationPermissionToasts
    })
  }

  const selectedModel = catalog.find((m) => m.id === voiceSettings.sttModel)

  const compatibleModel = catalog.find((m) => m.provider === 'openai-compatible')
  const compatibleConfigured =
    compatibleModel !== undefined &&
    modelStates.some((s) => s.id === compatibleModel.id && s.status === 'ready')

  const openOpenAiDialog = (modelId: string | null = null): void => {
    setPendingCloudModelId(modelId)
    setOpenAiApiKeyDraft('')
    setOpenAiDialogOpen(true)
  }

  const openCompatibleDialog = (modelId: string | null): void => {
    setPendingCloudModelId(modelId)
    setCompatibleDialogOpen(true)
  }

  const openCloudSetup = (modelId: string): void => {
    const provider = catalog.find((m) => m.id === modelId)?.provider
    if (provider === 'deepgram') {
      setDeepgramSetup({ modelId })
    } else if (provider === 'openai-compatible') {
      openCompatibleDialog(modelId)
    } else {
      openOpenAiDialog(modelId)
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

  const saveOpenAiApiKey = async (): Promise<void> => {
    setOpenAiKeyPending(true)
    try {
      await window.api.speech.saveOpenAiApiKey(openAiApiKeyDraft)
      updateVoiceSettings({
        openAiApiKeyConfigured: true,
        sttModel: pendingCloudModelId ?? voiceSettings.sttModel
      })
      await refreshModelStates()
      setOpenAiDialogOpen(false)
      setOpenAiApiKeyDraft('')
      setPendingCloudModelId(null)
      toast.success(t('auto.components.settings.VoicePane.506df81ba6', 'OpenAI API key saved'))
    } catch (err) {
      toast.error(
        readIpcErrorMessage(err) ??
          t('auto.components.settings.VoicePane.8572bbb537', 'Failed to save OpenAI API key')
      )
    } finally {
      if (mountedRef.current) {
        setOpenAiKeyPending(false)
      }
    }
  }

  const clearOpenAiApiKey = async (): Promise<void> => {
    setOpenAiKeyPending(true)
    try {
      await window.api.speech.clearOpenAiApiKey()
      updateVoiceSettings({
        openAiApiKeyConfigured: false,
        sttModel: selectedModel?.provider === 'openai' ? '' : voiceSettings.sttModel
      })
      await refreshModelStates()
      setOpenAiDialogOpen(false)
      setOpenAiApiKeyDraft('')
      setPendingCloudModelId(null)
      toast.success(t('auto.components.settings.VoicePane.37aba8bb63', 'OpenAI API key cleared'))
    } catch (err) {
      toast.error(
        readIpcErrorMessage(err) ??
          t('auto.components.settings.VoicePane.62d2a84d31', 'Failed to clear OpenAI API key')
      )
    } finally {
      if (mountedRef.current) {
        setOpenAiKeyPending(false)
      }
    }
  }

  const selectedState = selectedModel
    ? modelStates.find((s) => s.id === selectedModel.id)
    : undefined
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
        permissionStatus={permission.statusRegion}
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
          cloudBlocked={cloudBlocked}
          onSetUp={setUpDictation}
          onUpdateVoiceSettings={updateVoiceSettings}
          onOpenCloudSetup={openCloudSetup}
          onRefreshModelStates={refreshModelStates}
          cloudSettings={
            <>
              {voiceSettings.openAiApiKeyConfigured ? (
                <>
                  <div data-settings-row="" className="py-3 empty:hidden">
                    <UnsealedCredentialNotice
                      protection={openAiKeyProtection}
                      credentialName={t(
                        'auto.components.settings.VoicePane.openAiKeyName',
                        'Your OpenAI transcription key'
                      )}
                    />
                  </div>
                  <OpenAiTranscriptionSettingsRow
                    configured
                    disabled={openAiKeyPending}
                    onConfigure={() => openOpenAiDialog(null)}
                    onClear={() => void clearOpenAiApiKey()}
                  />
                </>
              ) : null}
              <DeepgramTranscriptionKeySettings
                voiceSettings={voiceSettings}
                onUpdateVoiceSettings={updateVoiceSettings}
                modelReady={modelStates.some(
                  (s) =>
                    s.status === 'ready' &&
                    catalog.find((m) => m.id === s.id)?.provider === 'deepgram'
                )}
                setup={deepgramSetup}
                onSetupChange={setDeepgramSetup}
                onSaved={(modelId) => {
                  if (modelId) {
                    updateVoiceSettings({ sttModel: modelId })
                  }
                  refreshModelStates()
                }}
                onCleared={() => {
                  // Another model may have been picked while the key was being cleared. The ref also keeps
                  // picks whose write failed, so the saved selection must be a Deepgram model too.
                  const savedId = useAppStore.getState().settings?.voice?.sttModel
                  const isDeepgram = (id: string | undefined): boolean =>
                    catalog.find((m) => m.id === id)?.provider === 'deepgram'
                  if (isDeepgram(voiceSettingsRef.current.sttModel) && isDeepgram(savedId)) {
                    updateVoiceSettings({ sttModel: '' })
                  }
                  refreshModelStates()
                }}
              />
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

      {cloudBlocked ? null : (
        <VoiceCleanupSettings
          settings={settings}
          voiceSettings={voiceSettings}
          onUpdateVoiceSettings={updateVoiceSettings}
          writeSourceControlAiSettings={writeSourceControlAiSettings}
        />
      )}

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
        open={openAiDialogOpen}
        configured={voiceSettings.openAiApiKeyConfigured}
        apiKeyDraft={openAiApiKeyDraft}
        pending={openAiKeyPending}
        onOpenChange={setOpenAiDialogOpen}
        onApiKeyDraftChange={setOpenAiApiKeyDraft}
        onSave={() => void saveOpenAiApiKey()}
        onClear={() => void clearOpenAiApiKey()}
      />
    </div>
  )
}
