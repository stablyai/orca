import { useState } from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

type GiteaItemDescriptionProps = {
  body: string | undefined
  /** False until the item's real body has loaded, so a save never starts from a stale draft. */
  editable: boolean
  onSave: (body: string) => Promise<boolean>
}

export function GiteaItemDescription({
  body,
  editable,
  onSave
}: GiteaItemDescriptionProps): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const hasText = Boolean(body?.trim())

  const save = async (): Promise<void> => {
    if (draft === null || saving) {
      return
    }
    setSaving(true)
    const saved = await onSave(draft)
    setSaving(false)
    if (saved) {
      setDraft(null)
    }
  }

  if (draft !== null) {
    return (
      <section className="flex flex-col gap-2 border-b border-border/40 px-4 py-4">
        <Textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={10}
          autoFocus
          disabled={saving}
          placeholder={t('auto.components.gitea.item.description.placeholder', 'Description')}
          aria-label={t('auto.components.gitea.item.description.placeholder', 'Description')}
        />
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="xs" disabled={saving} onClick={() => setDraft(null)}>
            <X className="size-3.5" />
            {t('auto.components.gitea.item.description.cancel', 'Cancel')}
          </Button>
          <Button size="xs" disabled={saving || draft === (body ?? '')} onClick={() => void save()}>
            {saving ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Check className="size-3.5" />
            )}
            {t('auto.components.gitea.item.description.save', 'Save')}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section className="flex items-start gap-2 border-b border-border/40 px-4 py-4">
      <div className="min-w-0 flex-1">
        {hasText ? (
          <CommentMarkdown content={body ?? ''} className="text-[14px] leading-relaxed" />
        ) : (
          <p className="text-sm italic text-muted-foreground">
            {t('auto.components.gitea.item.description.empty', 'No description provided.')}
          </p>
        )}
      </div>
      {editable ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0"
              onClick={() => setDraft(body ?? '')}
              aria-label={t('auto.components.gitea.item.description.edit', 'Edit description')}
            >
              <Pencil className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {t('auto.components.gitea.item.description.edit', 'Edit description')}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </section>
  )
}
