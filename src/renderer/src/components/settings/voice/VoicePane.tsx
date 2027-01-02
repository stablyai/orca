import { useInlineSuccess } from '@/hooks/use-inline-success'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import { CREDENTIAL_CHANGED_ERROR } from '#shared/secure-storage/integration-credential-errors'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import type {
  OpenAiCompatibleSpeechProvider,
  SpeechModelManifest,
  VoiceSettings
} from '#shared/speech/speech-types'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { OpenAiTranscriptionKeyDialog } from './OpenAiTranscriptionKeyDialog'
import { OpenAiCompatibleProviderDialog } from './OpenAiCompatibleProviderDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'
import { VoiceWordsSettings } from './VoiceWordsSettings'
import { VoiceCleanupSettings } from './VoiceCleanupSettings'
import type { SourceControlAiSettingsPatch } from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import { VoiceInputSettings } from './VoiceInputSettings'
import { isSpeechModelDownloading } from './voice-speech-model-rows'
import { VoiceDictationSettings } from './VoiceDictationSettings'
import {
  clearRemovedCloudModel,
  createSpeechCatalogLoader,
  nextCloudModel,
  speechCatalogKey,
  recommendedLocalModel,
  setUpDictation
} from './first-run-setup'
import { VoiceModelUnloadSetting } from './VoiceModelUnloadSetting'
import { VoiceSpeechModelSection } from './VoiceSpeechModelSection'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { VoiceSpeechGpuSetting } from './VoiceSpeechGpuSetting'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { speechModelRatingLanguage } from '#shared/speech/models/speech-model-quality'
import { appStoreActions } from '@/store/actions'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'

type VoicePaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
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
  // Keep manual choices available while a new recommendation is pending.
  const catalogKey = speechCatalogKey(voiceSettings, settings.uiLanguage)
  const [loadCatalog] = useState(createSpeechCatalogLoader)
  const [result, setCatalog] = useState<{ key: string; models: SpeechModelManifest[] } | null>(null)
  const loadedCatalog =
    result?.key === catalogKey
      ? result.models
      : (result?.models.map((model) => ({ ...model, recommended: false })) ?? null)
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
  const mountedRef = useRef(true)

  const handlePaneRef = useCallback((node: HTMLDivElement | null): void => {
    mountedRef.current = node !== null
  }, [])

  const readVoice = useCallback(
    () => useAppStore.getState().settings?.voice ?? defaultVoiceSettings,
    [defaultVoiceSettings]
  )
  const setupId = useRef(0)
  const inputWrite = useRef<Promise<void> | undefined>(undefined)
  const updateVoiceSettings = useCallback(
    (updates: Partial<VoiceSettings>): void | Promise<void> => {
      const write = updateSettings({ voice: { ...readVoice(), ...updates } })
      if ('dictationLanguage' in updates || 'speechGpu' in updates || 'sttModel' in updates) {
        inputWrite.current = Promise.resolve(write)
      }
      return write
    },
    [readVoice, updateSettings]
  )

  useEffect(() => {
    let cancelled = false
    void loadCatalog(catalogKey)
      .then((nextCatalog) => {
        if (!cancelled) {
          setCatalog({ key: catalogKey, models: nextCatalog })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [catalogKey, loadCatalog])

  const syncOpenAiKeyStatus = useCallback(
    async (isCurrent: () => boolean, alwaysRefresh = false): Promise<void> => {
      const status = await window.api.speech.getOpenAiApiKeyStatus().catch(() => null)
      if (!status || !isCurrent()) {
        return
      }
      setOpenAiKeyProtection(status.protection)
      const changed = status.configured !== readVoice().openAiApiKeyConfigured
      if (changed) {
        await updateVoiceSettings({ openAiApiKeyConfigured: status.configured })
      }
      if (changed || alwaysRefresh) {
        await refreshModelStates()
      }
    },
    [readVoice, refreshModelStates, updateVoiceSettings]
  )

  useEffect(() => {
    let cancelled = false
    refreshModelStates()
    void syncOpenAiKeyStatus(() => !cancelled)
    return () => {
      cancelled = true
    }
  }, [refreshModelStates, syncOpenAiKeyStatus, voiceSettings.openAiApiKeyConfigured])

  useEffect(() => {
    const cleanup = window.api.speech.onDownloadProgress(() => {
      refreshModelStates()
    })
    return cleanup
  }, [refreshModelStates])

  const setup = async (downloadId?: string): Promise<void> => {
    const write = inputWrite.current
    if (write) {
      await write
      if (!mountedRef.current || inputWrite.current !== write) {
        return
      }
    }
    permission.clear()
    if (!downloadId && voiceSettings.enabled) {
      markFeatureTipsSeen(['voice-dictation'])
      void updateVoiceSettings({ enabled: false })
      return
    }
    const id = downloadId && readVoice().sttModel ? setupId.current : ++setupId.current
    await setUpDictation({
      readVoice,
      readUiLanguage: () => useAppStore.getState().settings?.uiLanguage,
      markFeatureTipsSeen,
      updateVoiceSettings: (patch) => updateSettings({ voice: { ...readVoice(), ...patch } }),
      refreshModelStates,
      loadCatalog,
      downloadId,
      setPermissionPending,
      isMounted: () => mountedRef.current && setupId.current === id,
      isSuperseded: () => inputWrite.current !== write,
      notifyPermissionGranted: () =>
        permission.confirm(
          t('auto.components.settings.VoicePane.cd9fe37556', 'Microphone permission granted')
        )
    })
  }

  const selectedModel = catalog.find((m) => m.id === voiceSettings.sttModel)

  // Unfiltered: a saved provider stays removable while the team blocks cloud models.
  const compatibleModel = loadedCatalog?.find((m) => m.provider === 'openai-compatible')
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
    if (catalog.find((m) => m.id === modelId)?.provider === 'openai-compatible') {
      openCompatibleDialog(modelId)
    } else {
      openOpenAiDialog(modelId)
    }
  }

  const saveCompatibleProvider = async (input: OpenAiCompatibleSpeechProvider): Promise<void> => {
    const modelId = pendingCloudModelId
    const previous = readVoice().sttModel
    try {
      await window.api.speech.saveOpenAiCompatibleProvider(input)
    } catch (err) {
      if (readIpcErrorMessage(err) === CREDENTIAL_CHANGED_ERROR) {
        await refreshModelStates()
      }
      throw err
    }
    const patch = nextCloudModel(readVoice().sttModel, previous, modelId)
    if (patch.sttModel) {
      updateVoiceSettings(patch)
    }
    refreshModelStates()
  }

  const removeCompatibleProvider = async (): Promise<void> => {
    try {
      await window.api.speech.clearOpenAiCompatibleProvider()
      const patch = clearRemovedCloudModel(readVoice().sttModel, loadedCatalog, 'openai-compatible')
      if ('sttModel' in patch) {
        updateVoiceSettings(patch)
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
    const modelId = pendingCloudModelId
    const previousModel = readVoice().sttModel
    setOpenAiKeyPending(true)
    try {
      await window.api.speech.saveOpenAiApiKey(openAiApiKeyDraft)
      updateVoiceSettings({
        openAiApiKeyConfigured: true,
        ...nextCloudModel(readVoice().sttModel, previousModel, modelId)
      })
      await refreshModelStates()
      setOpenAiDialogOpen(false)
      setOpenAiApiKeyDraft('')
      toast.success(t('auto.components.settings.VoicePane.506df81ba6', 'OpenAI API key saved'))
    } catch (err) {
      const message = readIpcErrorMessage(err)
      toast.error(
        message ??
          t('auto.components.settings.VoicePane.8572bbb537', 'Failed to save OpenAI API key')
      )
      if (message === CREDENTIAL_CHANGED_ERROR) {
        await syncOpenAiKeyStatus(() => mountedRef.current, true)
      }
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
        ...clearRemovedCloudModel(readVoice().sttModel, loadedCatalog, 'openai')
      })
      await refreshModelStates()
      setOpenAiDialogOpen(false)
      setOpenAiApiKeyDraft('')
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
  const suggestedModel =
    selectedModel?.provider === 'local' ? selectedModel : recommendedLocalModel(catalog)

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
        onToggleVoiceDictation={() => void setup()}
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
          onSetUp={(id) => void setup(id)}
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
                    onConfigure={cloudBlocked ? undefined : () => openOpenAiDialog(null)}
                    onClear={() => void clearOpenAiApiKey()}
                  />
                </>
              ) : null}
              {compatibleConfigured ? (
                <OpenAiTranscriptionSettingsRow
                  variant="compatible"
                  configured
                  disabled={false}
                  onConfigure={cloudBlocked ? undefined : () => openCompatibleDialog(null)}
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
        onSave={saveCompatibleProvider}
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
