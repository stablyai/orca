import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { callRuntimeResult } from '@/web/runtime/client/web-runtime-calls'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { OPENAI_COMPATIBLE_SPEECH_MODEL_ID } from '../../../../../shared/speech/openai-compatible-endpoint'
import { OpenAiCompatibleProviderDialog } from './OpenAiCompatibleProviderDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'

type WebHostVoicePaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

/** A paired browser has no speech models of its own: the host transcribes, so only the cloud provider is set here. */
export function WebHostVoicePane({
  settings,
  updateSettings
}: WebHostVoicePaneProps): React.JSX.Element {
  const t = useTranslate()
  const voice = settings.voice ?? getDefaultVoiceSettings()
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const canCapture = Boolean(globalThis.navigator?.mediaDevices?.getUserMedia)

  const refresh = useCallback((): void => {
    void window.api.speech
      .getOpenAiCompatibleProvider()
      .then((summary) => setConfigured(summary !== null))
      .catch(() => setConfigured(false))
  }, [])

  useEffect(refresh, [refresh])

  const selectOnHost = async (modelId: string, enabled: boolean): Promise<void> => {
    await callRuntimeResult('speech.dictation.setup', { enabled, modelId })
    updateSettings({
      voice: { ...voice, sttModel: modelId, enabled: enabled && canCapture }
    })
  }

  const handleSaved = (): void => {
    setConfigured(true)
    void selectOnHost(OPENAI_COMPATIBLE_SPEECH_MODEL_ID, true).catch((err) =>
      toast.error(
        readIpcErrorMessage(err) ??
          t(
            'components.settings.voice.openAiCompatible.updateFailed',
            'Could not update the provider'
          )
      )
    )
  }

  const clear = async (): Promise<void> => {
    try {
      await window.api.speech.clearOpenAiCompatibleProvider()
      if (voice.sttModel === OPENAI_COMPATIBLE_SPEECH_MODEL_ID) {
        await selectOnHost('', false)
      }
      setConfigured(false)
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

  return (
    <div className="flex flex-col gap-3">
      <OpenAiTranscriptionSettingsRow
        variant="compatible"
        configured={configured === true}
        disabled={configured === null}
        onConfigure={() => setDialogOpen(true)}
        onClear={() => void clear()}
      />
      {canCapture ? null : (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.settings.voice.web.needsSecureContext',
            'This browser blocks the microphone on pages that are not https. Open the server over https to dictate.'
          )}
        </p>
      )}
      <OpenAiCompatibleProviderDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onSaved={handleSaved}
      />
    </div>
  )
}
