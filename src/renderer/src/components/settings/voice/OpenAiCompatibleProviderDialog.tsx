import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useEffect, useState } from 'react'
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
import { Switch } from '../../ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { OpenAiCompatibleSpeechProviderSummary } from '../../../../../shared/speech/speech-types'
import {
  isLoopbackTranscriptionEndpoint,
  isSameOpenAiCompatibleEndpoint
} from '../../../../../shared/speech/openai-compatible-endpoint'

type OpenAiCompatibleProviderDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}

export function OpenAiCompatibleProviderDialog({
  open,
  onOpenChange,
  onSaved
}: OpenAiCompatibleProviderDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [streamLocalSegments, setStreamLocalSegments] = useState(false)
  const [saved, setSaved] = useState<OpenAiCompatibleSpeechProviderSummary | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    setApiKey('')
    void window.api.speech
      .getOpenAiCompatibleProvider()
      .then((summary) => {
        if (cancelled) {
          return
        }
        setBaseUrl(summary?.baseUrl ?? '')
        setModel(summary?.model ?? '')
        setSaved(summary)
        setStreamLocalSegments(summary?.streamLocalSegments === true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open])

  const [attempted, setAttempted] = useSubmitAttempt(open)
  const urlError = useFieldError(attempted && !baseUrl.trim())
  const modelError = useFieldError(attempted && !model.trim())
  const canSave = !pending && baseUrl.trim() !== '' && model.trim() !== ''
  const canStreamLocalSegments = isLoopbackTranscriptionEndpoint(baseUrl)
  const keepsSavedKey =
    saved?.hasApiKey === true && isSameOpenAiCompatibleEndpoint(saved.baseUrl, baseUrl)

  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    setAttempted(true)
    if (!canSave) {
      return
    }
    setPending(true)
    try {
      await window.api.speech.saveOpenAiCompatibleProvider({
        baseUrl,
        model,
        apiKey,
        streamLocalSegments: canStreamLocalSegments && streamLocalSegments
      })
      onSaved()
      onOpenChange(false)
    } catch (err) {
      toast.error(
        readIpcErrorMessage(err) ??
          t(
            'components.settings.voice.openAiCompatible.updateFailed',
            'Could not update the provider'
          )
      )
    }
    setPending(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t('components.settings.voice.openAiCompatible.title', 'OpenAI-compatible provider')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.settings.voice.openAiCompatible.description',
              'Audio goes here only when you select the OpenAI-compatible model. Supports Groq, Mistral, OpenAI and local servers.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(event) => void save(event)}>
          <div className="space-y-2">
            <Label htmlFor="openai-compatible-base-url">
              {t('components.settings.voice.openAiCompatible.baseUrl', 'Base URL')}
            </Label>
            <Input
              id="openai-compatible-base-url"
              {...urlError.props}
              value={baseUrl}
              placeholder={t(
                'components.settings.voice.openAiCompatible.baseUrlPlaceholder',
                'https://api.groq.com/openai/v1'
              )}
              spellCheck={false}
              disabled={pending}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
            {urlError.hint}
          </div>
          <div className="space-y-2">
            <Label htmlFor="openai-compatible-model">
              {t('components.settings.voice.openAiCompatible.model', 'Model')}
            </Label>
            <Input
              id="openai-compatible-model"
              {...modelError.props}
              value={model}
              placeholder={t(
                'components.settings.voice.openAiCompatible.modelPlaceholder',
                'whisper-large-v3-turbo'
              )}
              spellCheck={false}
              disabled={pending}
              onChange={(event) => setModel(event.target.value)}
            />
            {modelError.hint}
          </div>
          <div className="space-y-2">
            <Label htmlFor="openai-compatible-api-key">
              {t('components.settings.voice.openAiCompatible.apiKey', 'API Key')}
            </Label>
            <Input
              id="openai-compatible-api-key"
              type="password"
              value={apiKey}
              placeholder={
                keepsSavedKey
                  ? t('components.settings.voice.openAiCompatible.keySaved', 'Saved key kept')
                  : t(
                      'components.settings.voice.openAiCompatible.keyOptional',
                      'Optional for local servers'
                    )
              }
              disabled={pending}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </div>
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
            <Lock className="size-3 shrink-0 text-muted-foreground opacity-70 forced-colors:opacity-100" />
            {t(
              'auto.components.settings.OpenAiTranscriptionKeyDialog.d246b2bdb3',
              'Local runtime keys are stored in ~/.orca using Electron encrypted storage when available.'
            )}
          </p>
          {canStreamLocalSegments && (
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor="openai-compatible-stream">
                  {t(
                    'components.settings.voice.openAiCompatible.streamLocalSegments',
                    'Transcribe while recording'
                  )}
                </Label>
                <p
                  id="openai-compatible-stream-description"
                  className="text-xs text-muted-foreground"
                >
                  {t(
                    'components.settings.voice.openAiCompatible.streamLocalSegmentsDescription',
                    'Send speech in segments to this local server as you record. Words can appear before you stop.'
                  )}
                </p>
              </div>
              <Switch
                id="openai-compatible-stream"
                aria-describedby="openai-compatible-stream-description"
                checked={streamLocalSegments}
                disabled={pending}
                onCheckedChange={setStreamLocalSegments}
              />
            </div>
          )}
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              {t('components.settings.voice.openAiCompatible.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
