import { useEffect, useState } from 'react'
import type { DoubaoSpeechCredentialsSummary } from '../../../../../shared/speech/speech-types'
import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { DoubaoSpeechProviderDialog } from './DoubaoSpeechProviderDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'

type Props = {
  setupModelId: string | null
  onSelectModel: (modelId: string) => void
  onClearSelectedModel: () => void
  onRefreshModelStates: () => Promise<void>
  onSetupConsumed: () => void
}

export function DoubaoSpeechSettings({
  setupModelId,
  onSelectModel,
  onClearSelectedModel,
  onRefreshModelStates,
  onSetupConsumed
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [configured, setConfigured] = useState<DoubaoSpeechCredentialsSummary | null>(null)
  const [protection, setProtection] = useState<SecretAtRestProtection | null>(null)
  const [credentialsExist, setCredentialsExist] = useState(false)
  const [credentialsReadable, setCredentialsReadable] = useState(true)
  const [credentialStatusLoaded, setCredentialStatusLoaded] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    void window.api.speech
      .getDoubaoCredentials()
      .then((status) => {
        if (!cancelled) {
          setConfigured(status.provider)
          setProtection(status.protection)
          setCredentialsExist(status.exists)
          setCredentialsReadable(status.readable)
          setCredentialStatusLoaded(true)
        }
      })
      .catch(() => {
        // A failed status read must not wedge the row: let Set up open the dialog anyway.
        if (!cancelled) {
          setCredentialStatusLoaded(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const clear = async (): Promise<void> => {
    try {
      await window.api.speech.clearDoubaoCredentials()
      setConfigured(null)
      setProtection(null)
      setCredentialsExist(false)
      setCredentialsReadable(true)
      onClearSelectedModel()
      await onRefreshModelStates()
    } catch (error) {
      toast.error(
        readIpcErrorMessage(error) ??
          t('components.settings.voice.doubao.clearFailed', 'Could not clear credentials')
      )
    }
  }

  const handleSaved = (
    result: {
      provider: DoubaoSpeechCredentialsSummary | null
      protection: SecretAtRestProtection | null
    },
    modelId: string | null
  ): void => {
    setConfigured(result.provider)
    setProtection(result.protection)
    setCredentialsExist(true)
    setCredentialsReadable(true)
    setCredentialStatusLoaded(true)
    if (modelId) {
      onSelectModel(modelId)
    }
    onSetupConsumed()
    void onRefreshModelStates()
  }

  const handleCleared = (): void => {
    setConfigured(null)
    setProtection(null)
    setCredentialsExist(false)
    setCredentialsReadable(true)
    onClearSelectedModel()
    onSetupConsumed()
    void onRefreshModelStates()
  }

  return (
    <>
      {credentialsExist ? (
        <div data-settings-row="" className="py-3 empty:hidden">
          <UnsealedCredentialNotice
            protection={protection}
            credentialName={t(
              'components.settings.voice.doubao.credentialName',
              'Your Doubao credentials'
            )}
          />
        </div>
      ) : null}
      <OpenAiTranscriptionSettingsRow
        variant="doubao"
        configured={credentialsExist}
        readable={credentialsReadable}
        disabled={false}
        onConfigure={() => setDialogOpen(true)}
        onClear={() => void clear()}
      />
      <DoubaoSpeechProviderDialog
        open={credentialStatusLoaded && (dialogOpen || setupModelId !== null)}
        configured={configured}
        credentialExists={credentialsExist}
        credentialReadable={credentialsReadable}
        credentialStatusLoaded={credentialStatusLoaded}
        pendingModelId={setupModelId}
        onOpenChange={(open) => {
          setDialogOpen(open)
          if (!open) {
            setDialogOpen(false)
            onSetupConsumed()
          } else {
            setDialogOpen(true)
          }
        }}
        onSaved={handleSaved}
        onCleared={handleCleared}
      />
    </>
  )
}
