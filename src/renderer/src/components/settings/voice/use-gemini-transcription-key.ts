import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

export type GeminiTranscriptionKey = ReturnType<typeof useGeminiTranscriptionKey>

/** The Gemini key lives on the host like the OpenAI one; Settings only learns whether it exists. */
export function useGeminiTranscriptionKey({
  readSelectedModel,
  updateVoiceSettings,
  refreshModelStates
}: {
  /** Read at completion: the user may pick another model while a clear is in flight. */
  readSelectedModel: () => SpeechModelManifest | undefined
  updateVoiceSettings: (updates: Partial<VoiceSettings>) => void
  refreshModelStates: () => void | Promise<void>
}) {
  const t = useTranslate()
  const [configured, setConfigured] = useState(false)
  const [protection, setProtection] = useState<SecretAtRestProtection | null>(null)
  const [dialogOpen, setDialogOpenState] = useState(false)
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  // The model to select once the key saves. Any later selection or dismissal drops it, so a save
  // that lands after A -> B -> A never overrides the user; identity marks which open it belongs to.
  const pendingSelection = useRef<{ modelId: string } | null>(null)
  // Replaced on every open, so a save or clear that finishes late only closes the dialog it started from.
  const dialogSession = useRef({})
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    void window.api.speech
      .getGeminiApiKeyStatus()
      .then((status) => {
        if (mounted.current) {
          setConfigured(status.configured)
          setProtection(status.protection)
        }
      })
      .catch(() => {})
    return () => {
      mounted.current = false
    }
  }, [])

  const open = useCallback((modelId: string | null): void => {
    pendingSelection.current = modelId ? { modelId } : null
    dialogSession.current = {}
    setDraft('')
    setDialogOpenState(true)
  }, [])

  const cancelSelection = useCallback((): void => {
    pendingSelection.current = null
  }, [])

  const setDialogOpen = useCallback((next: boolean): void => {
    if (!next) {
      pendingSelection.current = null
    }
    setDialogOpenState(next)
  }, [])

  const run = async (
    action: () => Promise<void>,
    success: string,
    failure: string
  ): Promise<void> => {
    const session = dialogSession.current
    setPending(true)
    try {
      await action()
      const status = await window.api.speech.getGeminiApiKeyStatus()
      setConfigured(status.configured)
      setProtection(status.protection)
      await refreshModelStates()
      if (dialogSession.current === session) {
        setDialogOpenState(false)
        setDraft('')
        pendingSelection.current = null
      }
      toast.success(success)
    } catch (err) {
      toast.error(readIpcErrorMessage(err) ?? failure)
    }
    if (mounted.current) {
      setPending(false)
    }
  }

  const save = (): Promise<void> => {
    const selection = pendingSelection.current
    return run(
      async () => {
        await window.api.speech.saveGeminiApiKey(draft)
        if (selection && pendingSelection.current === selection) {
          updateVoiceSettings({ sttModel: selection.modelId })
        }
      },
      t('components.settings.voice.gemini.saved', 'Gemini API key saved'),
      t('components.settings.voice.gemini.saveFailed', 'Failed to save Gemini API key')
    )
  }

  const clear = (): Promise<void> =>
    run(
      async () => {
        await window.api.speech.clearGeminiApiKey()
        if (readSelectedModel()?.provider === 'gemini') {
          updateVoiceSettings({ sttModel: '' })
        }
      },
      t('components.settings.voice.gemini.cleared', 'Gemini API key cleared'),
      t('components.settings.voice.gemini.clearFailed', 'Failed to clear Gemini API key')
    )

  return {
    configured,
    protection,
    dialogOpen,
    setDialogOpen,
    draft,
    setDraft,
    pending,
    open,
    cancelSelection,
    save,
    clear
  }
}
