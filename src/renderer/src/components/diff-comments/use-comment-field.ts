import { useTranslate } from '@/i18n/use-translate'
import { useFieldError } from '@/components/ui/field-error'
import { getCommentBodyPresence } from '@/lib/source-control/review/comments/comment-body-submit-state'

export function useCommentField(body: string) {
  const t = useTranslate()
  const presence = getCommentBodyPresence(body)
  const field = useFieldError(
    presence === 'too-large-leading-whitespace' &&
      t(
        'forms.commentLeadingWhitespace',
        'Remove extra spaces or blank lines at the start of the comment.'
      )
  )
  return { ...field, canSubmit: presence === 'present' }
}
