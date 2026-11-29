import { useState } from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

type GiteaPrTitleProps = {
  title: string
  /** False until the PR detail loads, so an edit always starts from the server's title. */
  editable: boolean
  onSave: (title: string) => Promise<boolean>
}

export function GiteaPrTitle({ title, editable, onSave }: GiteaPrTitleProps): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async (): Promise<void> => {
    const next = draft?.trim()
    if (!next || next === title || saving) {
      return
    }
    setSaving(true)
    const saved = await onSave(next)
    setSaving(false)
    if (saved) {
      setDraft(null)
    }
  }

  if (draft !== null) {
    return (
      <div className="mt-1 flex items-center gap-1">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void save()
            } else if (event.key === 'Escape') {
              setDraft(null)
            }
          }}
          autoFocus
          disabled={saving}
          className="h-8"
          aria-label={t('auto.components.gitea.pr.title.label', 'Pull request title')}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={saving}
          onClick={() => setDraft(null)}
          aria-label={t('auto.components.gitea.pr.title.cancel', 'Cancel')}
        >
          <X className="size-4" />
        </Button>
        <Button
          size="icon-sm"
          disabled={saving || !draft.trim() || draft.trim() === title}
          onClick={() => void save()}
          aria-label={t('auto.components.gitea.pr.title.save', 'Save title')}
        >
          {saving ? <LoaderCircle className="size-4 animate-spin" /> : <Check className="size-4" />}
        </Button>
      </div>
    )
  }

  return (
    <div className="mt-1 flex items-start gap-1">
      <h2 className="min-w-0 text-[20px] font-semibold leading-tight text-foreground">{title}</h2>
      {editable ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="mt-0.5 shrink-0"
          onClick={() => setDraft(title)}
          aria-label={t('auto.components.gitea.pr.title.edit', 'Edit title')}
        >
          <Pencil className="size-3.5" />
        </Button>
      ) : null}
    </div>
  )
}
