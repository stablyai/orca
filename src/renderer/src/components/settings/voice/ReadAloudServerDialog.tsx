import { useState } from 'react'
import { Loader2, Lock } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { ReadAloudServerStatus } from '../../../../../shared/speech/read-aloud/read-aloud-params'
import { isSameOpenAiCompatibleSpeechEndpoint } from '../../../../../shared/speech/openai-compatible-endpoint'

type ReadAloudServerDialogProps = {
  open: boolean
  /** What is saved now; the form starts from it. */
  saved: ReadAloudServerStatus | null
  onOpenChange: (open: boolean) => void
  onSaved: (status: ReadAloudServerStatus) => void
}

export function ReadAloudServerDialog({
  open,
  saved,
  onOpenChange,
  onSaved
}: ReadAloudServerDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Closing mid-save would let Remove run first and the save then restore the server. */}
      <DialogContent busy={pending}>
        <DialogHeader>
          <DialogTitle>
            {t('components.settings.voice.readAloud.dialogTitle', 'Voice server')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.settings.voice.readAloud.dialogDescription',
              'Any OpenAI-compatible text-to-speech server that returns mp3, such as a local Kokoro or OpenAI. Orca asks it to say a short test phrase before saving.'
            )}
          </DialogDescription>
        </DialogHeader>
        {/* The content unmounts while closed, so each opening starts from what is saved. */}
        <ReadAloudServerForm
          saved={saved}
          pending={pending}
          onPendingChange={setPending}
          onDone={(status) => {
            onSaved(status)
            onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function ReadAloudServerForm({
  saved,
  pending,
  onPendingChange,
  onDone
}: {
  saved: ReadAloudServerStatus | null
  pending: boolean
  onPendingChange: (pending: boolean) => void
  onDone: (status: ReadAloudServerStatus) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? '')
  const [model, setModel] = useState(saved?.model ?? '')
  const [voice, setVoice] = useState(saved?.voice ?? '')
  const [apiKey, setApiKey] = useState('')

  const canSave = !pending && baseUrl.trim() !== '' && model.trim() !== '' && voice.trim() !== ''
  const keepsSavedKey =
    saved?.hasApiKey === true &&
    saved.baseUrl !== null &&
    isSameOpenAiCompatibleSpeechEndpoint(saved.baseUrl, baseUrl)

  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!canSave) {
      return
    }
    onPendingChange(true)
    try {
      const result = await window.api.speech.saveReadAloudServer({ baseUrl, model, voice, apiKey })
      if (!result.reachable) {
        toast.warning(
          t(
            'components.settings.voice.readAloud.savedUnreachable',
            'Saved, but the voice server did not answer. Read aloud will fail until it does.'
          )
        )
      }
      onDone(result)
    } catch (err) {
      toast.error(
        readIpcErrorMessage(err) ??
          t('components.settings.voice.readAloud.saveFailed', 'Could not save the voice server')
      )
    }
    onPendingChange(false)
  }

  return (
    <form className="space-y-3" onSubmit={(event) => void save(event)}>
      <div className="space-y-2">
        <Label htmlFor="voice-server-base-url">
          {t('components.settings.voice.readAloud.baseUrl', 'Base URL')}
        </Label>
        <Input
          id="voice-server-base-url"
          value={baseUrl}
          placeholder={t(
            'components.settings.voice.readAloud.baseUrlPlaceholder',
            'http://localhost:8880/v1'
          )}
          spellCheck={false}
          disabled={pending}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="voice-server-model">
            {t('components.settings.voice.readAloud.model', 'Model')}
          </Label>
          <Input
            id="voice-server-model"
            value={model}
            placeholder={t('components.settings.voice.readAloud.modelPlaceholder', 'kokoro')}
            spellCheck={false}
            disabled={pending}
            onChange={(event) => setModel(event.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="voice-server-voice">
            {t('components.settings.voice.readAloud.voice', 'Voice')}
          </Label>
          <Input
            id="voice-server-voice"
            value={voice}
            placeholder={t('components.settings.voice.readAloud.voicePlaceholder', 'af_heart')}
            spellCheck={false}
            disabled={pending}
            onChange={(event) => setVoice(event.target.value)}
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="voice-server-api-key">
          {t('components.settings.voice.readAloud.apiKey', 'API Key')}
        </Label>
        <Input
          id="voice-server-api-key"
          type="password"
          value={apiKey}
          placeholder={
            keepsSavedKey
              ? t('components.settings.voice.readAloud.keySaved', 'Saved key kept')
              : t('components.settings.voice.readAloud.keyOptional', 'Optional for local servers')
          }
          disabled={pending}
          onChange={(event) => setApiKey(event.target.value)}
        />
      </div>
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
        <Lock className="size-3 shrink-0" />
        {t(
          'auto.components.settings.OpenAiTranscriptionKeyDialog.d246b2bdb3',
          'Local runtime keys are stored in ~/.orca using Electron encrypted storage when available.'
        )}
      </p>
      <DialogFooter>
        <Button type="submit" disabled={!canSave}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : null}
          {t('components.settings.voice.readAloud.save', 'Test and save')}
        </Button>
      </DialogFooter>
    </form>
  )
}
