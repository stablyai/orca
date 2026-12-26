import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorText } from '../core/bot-presentation'

export function BotGroupEditPostDialog({
  text,
  onSave,
  onClose
}: {
  text: string
  onSave: (text: string) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = t('bots.groups.post.editTitle', 'Edit message')
  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await onSave(draft.trim())
      onClose()
    } catch (failure) {
      setSaving(false)
      setError(botErrorText(failure))
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent busy={saving} className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.groups.post.editDescription',
              'Bots that already answered won’t answer again. They read the new text with their next message.'
            )}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label={label}
          value={draft}
          disabled={saving}
          rows={6}
          className="max-h-[50vh]"
          onChange={(event) => setDraft(event.target.value)}
        />
        <DialogFooter className="items-center">
          {error ? (
            <span className="mr-auto text-xs text-destructive" role="alert">
              {error}
            </span>
          ) : null}
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {t('bots.share.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            disabled={saving || !draft.trim() || draft.trim() === text}
            onClick={() => void save()}
          >
            {t('bots.groups.post.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
