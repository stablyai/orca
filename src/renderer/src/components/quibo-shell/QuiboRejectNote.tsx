import type React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

const MAX_NOTE_CHARS = 8_000

/** Asks for an optional note before a rejection; whoever fixes it reads the note. */
export function QuiboRejectNote({
  disabled,
  onReject,
  onCancel
}: {
  disabled: boolean
  onReject: (note: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [note, setNote] = useState('')
  const label = t('quibo.shell.needsYou.rejectNote', 'What has to change? (optional)')
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        onReject(note.trim())
      }}
    >
      <Textarea
        autoFocus
        aria-label={label}
        placeholder={label}
        maxLength={MAX_NOTE_CHARS}
        value={note}
        disabled={disabled}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onCancel}>
          {t('quibo.shell.needsYou.cancelReject', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={disabled}>
          {t('quibo.shell.needsYou.confirmReject', 'Reject step')}
        </Button>
      </div>
    </form>
  )
}
