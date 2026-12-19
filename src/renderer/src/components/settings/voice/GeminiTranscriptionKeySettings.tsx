import { UnsealedCredentialNotice } from '../../provider-accounts/UnsealedCredentialNotice'
import { useTranslate } from '@/i18n/use-translate'
import { OpenAiTranscriptionKeyDialog } from './OpenAiTranscriptionKeyDialog'
import { OpenAiTranscriptionSettingsRow } from './OpenAiTranscriptionSettingsRow'
import type { GeminiTranscriptionKey } from './use-gemini-transcription-key'

export function GeminiTranscriptionKeyRow({
  gemini
}: {
  gemini: GeminiTranscriptionKey
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!gemini.configured) {
    return null
  }
  return (
    <>
      <div data-settings-row="" className="py-3 empty:hidden">
        <UnsealedCredentialNotice
          protection={gemini.protection}
          credentialName={t(
            'components.settings.voice.gemini.keyName',
            'Your Gemini transcription key'
          )}
        />
      </div>
      <OpenAiTranscriptionSettingsRow
        variant="gemini"
        configured
        disabled={gemini.pending}
        onConfigure={() => gemini.open(null)}
        onClear={() => void gemini.clear()}
      />
    </>
  )
}

export function GeminiTranscriptionKeyDialog({
  gemini
}: {
  gemini: GeminiTranscriptionKey
}): React.JSX.Element {
  return (
    <OpenAiTranscriptionKeyDialog
      provider="gemini"
      open={gemini.dialogOpen}
      configured={gemini.configured}
      apiKeyDraft={gemini.draft}
      pending={gemini.pending}
      onOpenChange={gemini.setDialogOpen}
      onApiKeyDraftChange={gemini.setDraft}
      onSave={() => void gemini.save()}
      onClear={() => void gemini.clear()}
    />
  )
}
