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
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

export type SpeechProviderDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}

type SavedSpeechProvider = { baseUrl: string; model: string; hasApiKey: boolean }

/** One provider's defaults and calls; keep it at module scope so its identity is stable. */
export type SpeechProviderForm = {
  /** Prefixes the input ids. */
  id: string
  defaultBaseUrl: string
  defaultModel: string
  keyRequired: boolean
  load: () => Promise<SavedSpeechProvider | null>
  save: (provider: { baseUrl: string; model: string; apiKey: string }) => Promise<void>
  /** Whether a saved key still applies to an edited base URL. */
  isSameEndpoint: (savedBaseUrl: string, baseUrl: string) => boolean
}

export function SpeechProviderDialog({
  form,
  title,
  description,
  baseUrlPlaceholder,
  modelPlaceholder,
  keyPlaceholder,
  open,
  onOpenChange,
  onSaved
}: SpeechProviderDialogProps & {
  form: SpeechProviderForm
  title: string
  description: string
  baseUrlPlaceholder: string
  modelPlaceholder: string
  keyPlaceholder: string
}): React.JSX.Element {
  const t = useTranslate()
  const [baseUrl, setBaseUrl] = useState(form.defaultBaseUrl)
  const [model, setModel] = useState(form.defaultModel)
  const [apiKey, setApiKey] = useState('')
  const [saved, setSaved] = useState<SavedSpeechProvider | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    setApiKey('')
    void form
      .load()
      .then((summary) => {
        if (cancelled) {
          return
        }
        setBaseUrl(summary?.baseUrl ?? form.defaultBaseUrl)
        setModel(summary?.model ?? form.defaultModel)
        setSaved(summary)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, form])

  const [attempted, setAttempted] = useSubmitAttempt(open)
  const urlError = useFieldError(attempted && !baseUrl.trim())
  const modelError = useFieldError(attempted && !model.trim())
  const keepsSavedKey = saved?.hasApiKey === true && form.isSameEndpoint(saved.baseUrl, baseUrl)
  const missingKey = form.keyRequired && !keepsSavedKey && !apiKey.trim()
  const keyError = useFieldError(attempted && missingKey)
  const canSave = !pending && baseUrl.trim() !== '' && model.trim() !== '' && !missingKey
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(
    () =>
      baseUrl !== (saved?.baseUrl ?? form.defaultBaseUrl) ||
      model !== (saved?.model ?? form.defaultModel) ||
      apiKey !== ''
  )

  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    setAttempted(true)
    if (!canSave) {
      return
    }
    setPending(true)
    try {
      await form.save({ baseUrl, model, apiKey })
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
      <DialogContent
        busy={pending}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(event) => void save(event)}>
          <div className="space-y-2">
            <Label htmlFor={`${form.id}-base-url`}>
              {t('components.settings.voice.openAiCompatible.baseUrl', 'Base URL')}
            </Label>
            <Input
              id={`${form.id}-base-url`}
              {...urlError.props}
              value={baseUrl}
              placeholder={baseUrlPlaceholder}
              spellCheck={false}
              disabled={pending}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
            {urlError.hint}
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${form.id}-model`}>
              {t('components.settings.voice.openAiCompatible.model', 'Model')}
            </Label>
            <Input
              id={`${form.id}-model`}
              {...modelError.props}
              value={model}
              placeholder={modelPlaceholder}
              spellCheck={false}
              disabled={pending}
              onChange={(event) => setModel(event.target.value)}
            />
            {modelError.hint}
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${form.id}-api-key`}>
              {t('components.settings.voice.openAiCompatible.apiKey', 'API Key')}
            </Label>
            <Input
              id={`${form.id}-api-key`}
              type="password"
              // The only field left to fill in when the others have defaults.
              autoFocus={form.keyRequired}
              {...keyError.props}
              value={apiKey}
              placeholder={
                keepsSavedKey
                  ? t('components.settings.voice.openAiCompatible.keySaved', 'Saved key kept')
                  : keyPlaceholder
              }
              disabled={pending}
              onChange={(event) => setApiKey(event.target.value)}
            />
            {keyError.hint}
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
