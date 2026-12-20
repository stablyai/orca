import { useRef, useState } from 'react'
import { LoaderCircle, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { hasBoundedCommentBodyText } from '@/lib/source-control/review/comments/comment-body-submit-state'
import {
  getScreenSubmitShortcutLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import { isUnassignedShortcutLabel } from '@/i18n/unassigned-label'
import { useTranslate } from '@/i18n/use-translate'

export function NotionTaskCommentBox({
  onSubmit
}: {
  /** Resolves to false when the comment was not saved, so the draft stays. */
  onSubmit: (body: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)
  const shortcut = getScreenSubmitShortcutLabel()
  const canSubmit = hasBoundedCommentBodyText(body) && !submitting

  const submit = async (): Promise<void> => {
    if (inFlight.current || !hasBoundedCommentBodyText(body)) {
      return
    }
    inFlight.current = true
    setSubmitting(true)
    const saved = await onSubmit(body)
    inFlight.current = false
    setSubmitting(false)
    if (saved) {
      setBody((current) => (current === body ? '' : current))
    }
  }

  return (
    <div className="flex flex-none items-end gap-2 border-t border-border/50 px-(--rail-page-gutter) py-3">
      <ImeTextarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            void submit()
          }
        }}
        placeholder={
          isUnassignedShortcutLabel(shortcut)
            ? t('auto.components.TaskPage.notionComment', 'Add a comment…')
            : t(
                'auto.components.TaskPage.notionCommentShortcut',
                'Add a comment… ({{value0}} to send)',
                { value0: shortcut }
              )
        }
        rows={2}
        className="max-h-40 min-h-9 flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm scrollbar-sleek placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
      />
      <Button
        size="icon-sm"
        onClick={() => void submit()}
        disabled={!canSubmit}
        aria-label={t('auto.components.TaskPage.notionSendComment', 'Send comment')}
      >
        {submitting ? <LoaderCircle className="animate-spin" /> : <Send />}
      </Button>
    </div>
  )
}
