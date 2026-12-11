import { useEffect, useState, type ComponentProps } from 'react'
import { toast } from 'sonner'
import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { TranscriptionKeyDialog, TranscriptionKeyProvider } from './TranscriptionKeyDialog'

type KeySettings = {
  openAiConfigured: boolean
  elevenLabsConfigured: boolean
  readSelectedProvider: () => SpeechModelManifest['provider'] | undefined
  updateVoiceSettings: (patch: Partial<VoiceSettings>) => void
  refreshModelStates: () => Promise<void>
}

async function runKeyChange(
  setPending: (pending: boolean) => void,
  change: () => Promise<void>,
  errorFallback: () => string
): Promise<void> {
  setPending(true)
  try {
    await change()
  } catch (error) {
    toast.error(readIpcErrorMessage(error) ?? errorFallback())
  } finally {
    setPending(false)
  }
}

export function useTranscriptionKeys({
  openAiConfigured,
  elevenLabsConfigured,
  readSelectedProvider,
  updateVoiceSettings,
  refreshModelStates
}: KeySettings) {
  const t = useTranslate()
  const [keySetup, setKeySetup] = useState<{
    provider: TranscriptionKeyProvider
    modelId: string | null
  } | null>(null)
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [keyPending, setKeyPending] = useState(false)
  const [openAiKeyProtection, setOpenAiKeyProtection] = useState<SecretAtRestProtection | null>(
    null
  )
  const [elevenLabsKeyProtection, setElevenLabsKeyProtection] =
    useState<SecretAtRestProtection | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.api.speech
      .getOpenAiApiKeyStatus()
      .then((status) => {
        if (cancelled) {
          return
        }
        setOpenAiKeyProtection(status.protection)
        if (status.configured !== openAiConfigured) {
          updateVoiceSettings({ openAiApiKeyConfigured: status.configured })
          refreshModelStates()
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [openAiConfigured, updateVoiceSettings, refreshModelStates])

  useEffect(() => {
    if (!elevenLabsConfigured) {
      return
    }
    let cancelled = false
    void window.api.speech
      .getElevenLabsApiKeyStatus()
      .then((status) => {
        if (!cancelled) {
          setElevenLabsKeyProtection(status.protection)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [elevenLabsConfigured])

  const openKeyDialog = (
    provider: TranscriptionKeyProvider,
    modelId: string | null = null
  ): void => {
    setApiKeyDraft('')
    setKeySetup({ provider, modelId })
  }

  const closeKeyDialog = (): void => {
    setKeySetup(null)
    setApiKeyDraft('')
  }

  const saveApiKey = (provider: TranscriptionKeyProvider): Promise<void> =>
    runKeyChange(
      setKeyPending,
      async () => {
        const save =
          provider === 'elevenlabs'
            ? window.api.speech.saveElevenLabsApiKey
            : window.api.speech.saveOpenAiApiKey
        await save(apiKeyDraft)
        updateVoiceSettings({
          ...(provider === 'openai' ? { openAiApiKeyConfigured: true } : {}),
          ...(keySetup?.modelId ? { sttModel: keySetup.modelId } : {})
        })
        await refreshModelStates()
        closeKeyDialog()
        toast.success(
          provider === 'elevenlabs'
            ? t('components.settings.voice.elevenLabs.saved', 'ElevenLabs API key saved')
            : t('auto.components.settings.VoicePane.506df81ba6', 'OpenAI API key saved')
        )
      },
      () =>
        provider === 'elevenlabs'
          ? t(
              'components.settings.voice.elevenLabs.saveFailed',
              'Failed to save ElevenLabs API key'
            )
          : t('auto.components.settings.VoicePane.8572bbb537', 'Failed to save OpenAI API key')
    )

  const clearApiKey = (provider: TranscriptionKeyProvider): Promise<void> =>
    runKeyChange(
      setKeyPending,
      async () => {
        const clear =
          provider === 'elevenlabs'
            ? window.api.speech.clearElevenLabsApiKey
            : window.api.speech.clearOpenAiApiKey
        await clear()
        const selectedProvider = readSelectedProvider()
        updateVoiceSettings({
          ...(provider === 'openai' ? { openAiApiKeyConfigured: false } : {}),
          ...(selectedProvider === provider ? { sttModel: '' } : {})
        })
        await refreshModelStates()
        closeKeyDialog()
        toast.success(
          provider === 'elevenlabs'
            ? t('components.settings.voice.elevenLabs.cleared', 'ElevenLabs API key cleared')
            : t('auto.components.settings.VoicePane.37aba8bb63', 'OpenAI API key cleared')
        )
      },
      () =>
        provider === 'elevenlabs'
          ? t(
              'components.settings.voice.elevenLabs.clearFailed',
              'Failed to clear ElevenLabs API key'
            )
          : t('auto.components.settings.VoicePane.62d2a84d31', 'Failed to clear OpenAI API key')
    )

  const configuredKeys = {
    openai: openAiConfigured,
    elevenlabs: elevenLabsConfigured
  }
  const dialog: ComponentProps<typeof TranscriptionKeyDialog> | null = keySetup
    ? {
        provider: keySetup.provider,
        open: true,
        configured: configuredKeys[keySetup.provider],
        apiKeyDraft,
        pending: keyPending,
        onOpenChange: (open) => {
          if (!open && !keyPending) {
            closeKeyDialog()
          }
        },
        onApiKeyDraftChange: setApiKeyDraft,
        onSave: () => void saveApiKey(keySetup.provider),
        onClear: () => void clearApiKey(keySetup.provider)
      }
    : null
  return {
    configured: configuredKeys,
    protection: { openai: openAiKeyProtection, elevenlabs: elevenLabsKeyProtection },
    pending: keyPending,
    open: openKeyDialog,
    clear: clearApiKey,
    dialog
  }
}
