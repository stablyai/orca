import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import type {
  SpeechModelManifest,
  SpeechModelState,
  VoiceSettings
} from '#shared/speech/speech-types'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { OpenAiTranscriptionKeyDialog } from './OpenAiTranscriptionKeyDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'

type DeepgramKeyStatus = { configured: boolean; protection: SecretAtRestProtection | null }

type DeepgramTranscriptionKeySettingsProps = {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
  catalog: SpeechModelManifest[]
  modelStates: SpeechModelState[]
  /** Non-null while the key dialog is open; `modelId` is the model to select once a key is saved. */
  setup: { modelId: string | null } | null
  onSetupChange: (setup: { modelId: string | null } | null) => void
  /** The settings write still in flight, if a model or language was just picked. */
  pendingWrite: () => Promise<void> | undefined
  onRefreshModelStates: () => Promise<void>
}

export function DeepgramTranscriptionKeySettings({
  voiceSettings,
  onUpdateVoiceSettings,
  catalog,
  modelStates,
  setup,
  onSetupChange,
  pendingWrite,
  onRefreshModelStates
}: DeepgramTranscriptionKeySettingsProps): React.JSX.Element {
  const t = useTranslate()
  const [status, setStatus] = useState<DeepgramKeyStatus>({ configured: false, protection: null })
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  // The dialog can be dismissed mid-save, which also drops its request to select a model.
  const setupRef = useRef(setup)
  useEffect(() => {
    setupRef.current = setup
  }, [setup])

  const isDeepgram = (id: string | undefined): boolean =>
    catalog.find((m) => m.id === id)?.provider === 'deepgram'
  // Re-reads the key status when it flips: a save or clear can finish after a tab switch.
  const modelReady = modelStates.some((s) => s.status === 'ready' && isDeepgram(s.id))

  useEffect(() => {
    let cancelled = false
    void window.api.speech
      .getDeepgramApiKeyStatus()
      .then((next) => {
        if (!cancelled) {
          setStatus(next)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [modelReady])

  const close = (): void => {
    setDraft('')
    onSetupChange(null)
  }

  // Promise chains: React Compiler skips components with try/finally.
  const save = (): void => {
    setPending(true)
    void window.api.speech
      .saveDeepgramApiKey(draft)
      .then((next) => {
        setStatus(next)
        const modelId = setupRef.current?.modelId
        if (modelId) {
          onUpdateVoiceSettings({ sttModel: modelId })
        }
        void onRefreshModelStates()
        close()
        toast.success(t('components.settings.voice.deepgram.saved', 'Deepgram API key saved'))
      })
      .catch((err) => {
        toast.error(
          readIpcErrorMessage(err) ??
            t('components.settings.voice.deepgram.saveFailed', 'Failed to save Deepgram API key')
        )
      })
      .finally(() => setPending(false))
  }

  const clear = (): void => {
    setPending(true)
    void window.api.speech
      .clearDeepgramApiKey()
      .then((next) => {
        setStatus(next)
        // Refresh first so the row stops offering Use; then the last pick's write can be awaited.
        void onRefreshModelStates()
          .then(pendingWrite)
          .then(() => {
            if (isDeepgram(useAppStore.getState().settings?.voice?.sttModel)) {
              onUpdateVoiceSettings({ sttModel: '' })
            }
          })
        close()
        toast.success(t('components.settings.voice.deepgram.cleared', 'Deepgram API key cleared'))
      })
      .catch((err) => {
        toast.error(
          readIpcErrorMessage(err) ??
            t('components.settings.voice.deepgram.clearFailed', 'Failed to clear Deepgram API key')
        )
      })
      .finally(() => setPending(false))
  }

  return (
    <>
      {status.configured ? (
        <>
          <div data-settings-row="" className="py-3 empty:hidden">
            <UnsealedCredentialNotice
              protection={status.protection}
              credentialName={t(
                'components.settings.voice.deepgram.keyName',
                'Your Deepgram transcription key'
              )}
            />
          </div>
          <OpenAiTranscriptionSettingsRow
            variant="deepgram"
            configured
            disabled={pending}
            onConfigure={() => onSetupChange({ modelId: null })}
            onClear={clear}
          />
          <SettingsSwitchRow
            label={t('components.settings.voice.deepgram.smartFormat', 'Smart formatting')}
            description={t(
              'components.settings.voice.deepgram.smartFormatDescription',
              'Writes numbers and dates as digits.'
            )}
            checked={voiceSettings.deepgramSmartFormat !== false}
            onChange={() =>
              onUpdateVoiceSettings({
                deepgramSmartFormat: voiceSettings.deepgramSmartFormat === false
              })
            }
          />
          <SettingsSwitchRow
            label={t('components.settings.voice.deepgram.profanityFilter', 'Filter profanity')}
            description={t(
              'components.settings.voice.deepgram.profanityFilterDescription',
              'Replaces swear words with asterisks.'
            )}
            checked={voiceSettings.deepgramProfanityFilter === true}
            onChange={() =>
              onUpdateVoiceSettings({
                deepgramProfanityFilter: voiceSettings.deepgramProfanityFilter !== true
              })
            }
          />
        </>
      ) : null}
      <OpenAiTranscriptionKeyDialog
        provider="deepgram"
        open={setup !== null}
        configured={status.configured}
        apiKeyDraft={draft}
        pending={pending}
        onOpenChange={(open) => {
          if (!open) {
            close()
          }
        }}
        onApiKeyDraftChange={setDraft}
        onSave={save}
        onClear={clear}
      />
    </>
  )
}
