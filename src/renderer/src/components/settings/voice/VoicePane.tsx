import { useInlineSuccess } from '@/hooks/use-inline-success'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import type {
  SpeechModelManifest,
  SpeechModelProvider,
  VoiceSettings
} from '#shared/speech/speech-types'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { OpenAiTranscriptionKeyDialog } from './OpenAiTranscriptionKeyDialog'
import { OpenAiCompatibleProviderDialog } from './OpenAiCompatibleProviderDialog'
import { GrokProviderDialog } from './GrokProviderDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'
import { VoiceWordsSettings } from './VoiceWordsSettings'
import { VoiceCleanupSettings } from './VoiceCleanupSettings'
import type { SourceControlAiSettingsPatch } from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import { VoiceInputSettings } from './VoiceInputSettings'
import { isSpeechModelDownloading } from './voice-speech-model-rows'
import { VoiceDictationSettings } from './VoiceDictationSettings'
import {
  createSpeechCatalogLoader,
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
  const [grokDialogOpen, setGrokDialogOpen] = useState(false)
  const mountedRef = useRef(true)
  // Merge async whole-object writes into committed current settings; render snapshots could undo toggles changed during IPC and disable the microphone picker.
  const voiceSettingsRef = useRef(voiceSettings)
  useEffect(() => {
    voiceSettingsRef.current = voiceSettings
  }, [voiceSettings])

  const handlePaneRef = useCallback((node: HTMLDivElement | null): void => {
    mountedRef.current = node !== null
  }, [])

  const setupId = useRef(0)
  const inputWrite = useRef<Promise<void> | undefined>(undefined)
  const updateVoiceSettings = useCallback(
    (updates: Partial<VoiceSettings>): void | Promise<void> => {
      const write = updateSettings({ voice: { ...voiceSettingsRef.current, ...updates } })
      if ('dictationLanguage' in updates || 'speechGpu' in updates || 'sttModel' in updates) {
        inputWrite.current = Promise.resolve(write)
      }
      return write
    },
    [updateSettings]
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

  useEffect(() => {
    let cancelled = false
    refreshModelStates()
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
    const readVoice = () => useAppStore.getState().settings?.voice ?? defaultVoiceSettings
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
  const providerOf = (modelId: string): SpeechModelProvider | undefined =>
    loadedCatalog?.find((m) => m.id === modelId)?.provider
  const selectedProvider = providerOf(voiceSettings.sttModel)
  const isProviderConfigured = (provider: SpeechModelProvider): boolean =>
    loadedCatalog?.some(
      (m) =>
        m.provider === provider && modelStates.some((s) => s.id === m.id && s.status === 'ready')
    ) === true

  const openOpenAiDialog = (modelId: string | null = null): void => {
    setPendingCloudModelId(modelId)
    setOpenAiApiKeyDraft('')
    setOpenAiDialogOpen(true)
  }

  const openCompatibleDialog = (modelId: string | null): void => {
    setPendingCloudModelId(modelId)
    setCompatibleDialogOpen(true)
  }

  const openGrokDialog = (modelId: string | null): void => {
    setPendingCloudModelId(modelId)
    setGrokDialogOpen(true)
  }

  const openCloudSetup = (modelId: string): void => {
    const provider = catalog.find((m) => m.id === modelId)?.provider
    if (provider === 'openai-compatible') {
      openCompatibleDialog(modelId)
    } else if (provider === 'grok') {
      openGrokDialog(modelId)
    } else {
      openOpenAiDialog(modelId)
    }
  }

  const handleProviderSaved = (): void => {
    if (pendingCloudModelId) {
      updateVoiceSettings({ sttModel: pendingCloudModelId })
    }
    setPendingCloudModelId(null)
    refreshModelStates()
  }

  const removeProvider = async (provider: 'openai-compatible' | 'grok'): Promise<void> => {
    try {
      await (provider === 'grok'
        ? window.api.speech.clearGrokProvider()
        : window.api.speech.clearOpenAiCompatibleProvider())
      // Another model may have been picked during the removal.
      if (providerOf(voiceSettingsRef.current.sttModel) === provider) {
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
        sttModel: selectedProvider === 'openai' ? '' : voiceSettings.sttModel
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
              {isProviderConfigured('grok') ? (
                <OpenAiTranscriptionSettingsRow
                  variant="grok"
                  configured
                  disabled={false}
                  onConfigure={cloudBlocked ? undefined : () => openGrokDialog(null)}
                  onClear={() => void removeProvider('grok')}
                />
              ) : null}
              {isProviderConfigured('openai-compatible') ? (
                <OpenAiTranscriptionSettingsRow
                  variant="compatible"
                  configured
                  disabled={false}
                  onConfigure={cloudBlocked ? undefined : () => openCompatibleDialog(null)}
                  onClear={() => void removeProvider('openai-compatible')}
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
        onSaved={handleProviderSaved}
      />

      <GrokProviderDialog
        open={grokDialogOpen}
        onOpenChange={setGrokDialogOpen}
        onSaved={handleProviderSaved}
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
