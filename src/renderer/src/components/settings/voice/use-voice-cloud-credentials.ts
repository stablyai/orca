import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import { useEffect, useRef, useState } from 'react'
import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

type CloudKeyProvider = 'openai' | 'soniox'

type UseVoiceCloudCredentialsOptions = {
  catalog: SpeechModelManifest[]
  selectedModel: SpeechModelManifest | undefined
  voiceSettings: VoiceSettings
  updateVoiceSettings: (updates: Partial<VoiceSettings>) => void
  refreshModelStates: () => Promise<void>
}

export function useVoiceCloudCredentials({
  catalog,
  selectedModel,
  voiceSettings,
  updateVoiceSettings,
  refreshModelStates
}: UseVoiceCloudCredentialsOptions) {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const voiceSettingsRef = useRef(voiceSettings)
  useEffect(() => {
    voiceSettingsRef.current = voiceSettings
  }, [voiceSettings])
  const sonioxVersionRef = useRef(0)
  const activeSetupIdRef = useRef(0)
  const compatibleSetupIdRef = useRef(0)

  const [keyDialogProvider, setKeyDialogProvider] = useState<CloudKeyProvider | null>(null)
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [apiKeyPending, setApiKeyPending] = useState(false)
  const [openAiKeyProtection, setOpenAiKeyProtection] = useState<SecretAtRestProtection | null>(
    null
  )
  const [sonioxConfigured, setSonioxConfigured] = useState(false)
  const [sonioxKeyProtection, setSonioxKeyProtection] = useState<SecretAtRestProtection | null>(
    null
  )
  const [pendingKeyModelId, setPendingKeyModelId] = useState<string | null>(null)
  const [pendingCompatibleModelId, setPendingCompatibleModelId] = useState<string | null>(null)
  const [compatibleDialogOpen, setCompatibleDialogOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    void window.api.speech
      .getOpenAiApiKeyStatus()
      .then((status) => {
        if (cancelled) {
          return
        }
        setOpenAiKeyProtection(status.protection)
        if (status.configured !== voiceSettings.openAiApiKeyConfigured) {
          updateVoiceSettings({ openAiApiKeyConfigured: status.configured })
          void refreshModelStates()
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshModelStates, updateVoiceSettings, voiceSettings.openAiApiKeyConfigured])

  useEffect(() => {
    let cancelled = false
    const version = sonioxVersionRef.current
    void window.api.speech
      .getSonioxApiKeyStatus()
      .then((status) => {
        if (cancelled || !status || sonioxVersionRef.current !== version) {
          return
        }
        setSonioxConfigured(status.configured)
        setSonioxKeyProtection(status.protection)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const openKeyDialog = (provider: CloudKeyProvider, modelId: string | null = null): void => {
    if (apiKeyPending) {
      return
    }
    activeSetupIdRef.current += 1
    setPendingKeyModelId(modelId)
    setApiKeyDraft('')
    setKeyDialogProvider(provider)
  }

  const openCompatibleDialog = (modelId: string | null): void => {
    if (apiKeyPending) {
      return
    }
    const setupId = activeSetupIdRef.current + 1
    activeSetupIdRef.current = setupId
    compatibleSetupIdRef.current = setupId
    setPendingCompatibleModelId(modelId)
    setCompatibleDialogOpen(true)
  }

  const handleCompatibleOpenChange = (open: boolean): void => {
    if (!open) {
      activeSetupIdRef.current += 1
      setPendingCompatibleModelId(null)
    }
    setCompatibleDialogOpen(open)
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
    if (
      compatibleSetupIdRef.current !== 0 &&
      activeSetupIdRef.current === compatibleSetupIdRef.current
    ) {
      if (pendingCompatibleModelId) {
        updateVoiceSettings({ sttModel: pendingCompatibleModelId })
      }
      setPendingCompatibleModelId(null)
    }
    void refreshModelStates()
  }

  const removeCompatibleProvider = async (): Promise<void> => {
    try {
      await window.api.speech.clearOpenAiCompatibleProvider()
      if (selectedModel?.provider === 'openai-compatible') {
        updateVoiceSettings({ sttModel: '' })
      }
      void refreshModelStates()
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
    provider: CloudKeyProvider,
    mode: 'save' | 'clear'
  ): Promise<void> => {
    if (apiKeyPending) {
      return
    }
    setApiKeyPending(true)
    const isSoniox = provider === 'soniox'
    const startedInDialog = keyDialogProvider === provider
    const targetModelId = pendingKeyModelId
    try {
      let completed = true
      if (mode === 'save') {
        if (isSoniox) {
          const result = await window.api.speech.saveSonioxApiKey(apiKeyDraft)
          if (!result) {
            toast.error(
              t('components.settings.voice.soniox.saveFailed', 'Failed to save Soniox API key')
            )
            completed = false
          } else {
            sonioxVersionRef.current += 1
            setSonioxConfigured(result.configured)
            setSonioxKeyProtection(result.protection)
            if (targetModelId) {
              updateVoiceSettings({ sttModel: targetModelId })
            }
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
          sonioxVersionRef.current += 1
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
      if (completed) {
        await refreshModelStates()
        if (startedInDialog) {
          setKeyDialogProvider((current) => (current === provider ? null : current))
          setApiKeyDraft('')
          setPendingKeyModelId((current) => (current === targetModelId ? null : current))
        }
        toast.success(
          mode === 'save'
            ? isSoniox
              ? t('components.settings.voice.soniox.keySaved', 'Soniox API key saved')
              : t('auto.components.settings.VoicePane.506df81ba6', 'OpenAI API key saved')
            : isSoniox
              ? t('components.settings.voice.soniox.keyCleared', 'Soniox API key cleared')
              : t('auto.components.settings.VoicePane.37aba8bb63', 'OpenAI API key cleared')
        )
      }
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
    }
    if (mountedRef.current) {
      setApiKeyPending(false)
    }
  }

  return {
    keyDialogProvider,
    setKeyDialogProvider,
    apiKeyDraft,
    setApiKeyDraft,
    apiKeyPending,
    openAiKeyProtection,
    sonioxConfigured,
    sonioxKeyProtection,
    compatibleDialogOpen,
    handleCompatibleOpenChange,
    openKeyDialog,
    openCompatibleDialog,
    openCloudSetup,
    handleCompatibleSaved,
    removeCompatibleProvider,
    updateCloudApiKey
  }
}
