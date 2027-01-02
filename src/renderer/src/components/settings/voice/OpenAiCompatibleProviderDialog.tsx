import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useEffect, useRef, useState } from 'react'
import { CREDENTIAL_CHANGED_ERROR } from '#shared/secure-storage/integration-credential-errors'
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
import type {
  OpenAiCompatibleSpeechProvider,
  OpenAiCompatibleSpeechProviderSummary
} from '../../../../../shared/speech/speech-types'
import { isSameOpenAiCompatibleEndpoint } from '../../../../../shared/speech/openai-compatible-endpoint'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { keptOrSaved } from './first-run-setup'

type OpenAiCompatibleProviderDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (input: OpenAiCompatibleSpeechProvider) => Promise<void>
}

export function OpenAiCompatibleProviderDialog({
  open,
  onOpenChange,
  onSave
}: OpenAiCompatibleProviderDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [typedBaseUrl, setTypedBaseUrl] = useState<string | null>(null)
  const [typedModel, setTypedModel] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [saved, setSaved] = useState<OpenAiCompatibleSpeechProviderSummary | null>(null)
  const [pending, setPending] = useState(false)
  const openingRef = useRef(0)

  useEffect(() => {
    const opening = ++openingRef.current
    if (!open) {
      return
    }
    setTypedBaseUrl(null)
    setTypedModel(null)
    setApiKey('')
    setSaved(null)
    void window.api.speech
      .getOpenAiCompatibleProvider()
      .then((summary) => {
        if (openingRef.current === opening) {
          setSaved(summary)
        }
      })
      .catch(() => {})
    return () => {
      openingRef.current += 1
    }
  }, [open])

  const baseUrl = keptOrSaved(typedBaseUrl, saved?.baseUrl)
  const model = keptOrSaved(typedModel, saved?.model)

  const [attempted, setAttempted] = useSubmitAttempt(open)
  const urlError = useFieldError(attempted && !baseUrl.trim())
  const modelError = useFieldError(attempted && !model.trim())
  const canSave = !pending && baseUrl.trim() !== '' && model.trim() !== ''
  const keepsSavedKey =
    saved?.hasApiKey === true && isSameOpenAiCompatibleEndpoint(saved.baseUrl, baseUrl)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () => baseUrl !== (saved?.baseUrl ?? '') || model !== (saved?.model ?? '') || apiKey !== ''
  )

  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    setAttempted(true)
    if (!canSave) {
      return
    }
    const opening = openingRef.current
    setPending(true)
    try {
      await onSave({ baseUrl, model, apiKey })
      onOpenChange(false)
    } catch (err) {
      const message = readIpcErrorMessage(err)
      toast.error(
        message ??
          t(
            'components.settings.voice.openAiCompatible.updateFailed',
            'Could not update the provider'
          )
      )
      if (message === CREDENTIAL_CHANGED_ERROR) {
        await window.api.speech
          .getOpenAiCompatibleProvider()
          .then((summary) => {
            if (openingRef.current === opening) {
              setSaved(summary)
            }
          })
          .catch(() => {})
      }
    }
    setPending(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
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
              onChange={(event) => setTypedBaseUrl(event.target.value)}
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
              onChange={(event) => setTypedModel(event.target.value)}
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
