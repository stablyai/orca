import { useFieldError } from '@/components/ui/field-error'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import {
  buildResolutionFieldValue,
  classifyTransitionRequirements,
  transitionAllowedValueKey,
  transitionAllowedValueLabel
} from '../../../../../../shared/jira/jira-transition-fields'
import type { JiraIssueUpdate, JiraTransition } from '../../../../../../shared/jira/jira-types'

type Props = {
  transition: JiraTransition
  issueScope: string | null
  pending: boolean
  onBack: () => void
  onSubmit: (updates: JiraIssueUpdate) => Promise<boolean>
}

export function JiraTransitionFieldsForm({
  transition,
  issueScope,
  pending,
  onBack,
  onSubmit
}: Props): React.JSX.Element | null {
  const t = useTranslate()
  const [resolution, setResolution] = useState('')
  const {
    body: comment,
    setBody: setComment,
    send
  } = useUnsentReviewText(`jira\0${issueScope}\0transition\0${transition.id}`)
  const requirement = classifyTransitionRequirements(transition)
  const [attempted, setAttempted] = useState(false)
  const commentState = getCommentBodySubmitState(comment)
  const resolutionField = useFieldError(attempted && !resolution)
  const commentField = useFieldError(
    attempted &&
      commentState.status !== 'ready' &&
      (commentState.status === 'empty' ||
        t('jira.transitions.leadingWhitespace', 'Remove leading whitespace from the comment.'))
  )
  if (requirement.kind !== 'form') {
    return null
  }
  const resolutionValue = requirement.resolution
    ? buildResolutionFieldValue(requirement.resolution, resolution)
    : null
  const canSubmit =
    (!requirement.resolution || resolutionValue !== null) &&
    (!requirement.commentRequired || commentState.status === 'ready')

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setAttempted(true)
    if (pending || !canSubmit || requirement.kind !== 'form') {
      return
    }
    const updates: JiraIssueUpdate = { transitionId: transition.id }
    if (requirement.resolution && resolutionValue) {
      updates.transitionFields = { [requirement.resolution.key]: resolutionValue }
    }
    if (requirement.commentRequired && commentState.status === 'ready') {
      updates.transitionComment = commentState.body
    }
    await send(() => onSubmit(updates))
  }

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <p className="text-sm font-medium">{transition.name}</p>
      {requirement.resolution ? (
        <div className="space-y-2">
          <Label htmlFor="jira-transition-resolution">{requirement.resolution.name}</Label>
          <Select value={resolution} onValueChange={setResolution} disabled={pending}>
            <SelectTrigger
              {...resolutionField.props}
              id="jira-transition-resolution"
              className="w-full"
              autoFocus
            >
              <SelectValue
                placeholder={t('jira.transitions.chooseResolution', 'Choose a resolution')}
              />
            </SelectTrigger>
            <SelectContent>
              {(requirement.resolution.allowedValues ?? [])
                .filter((value) => transitionAllowedValueKey(value))
                .map((value) => (
                  <SelectItem
                    key={transitionAllowedValueKey(value)}
                    value={transitionAllowedValueKey(value)}
                  >
                    {transitionAllowedValueLabel(value)}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {resolutionField.hint}
        </div>
      ) : null}
      {requirement.commentRequired ? (
        <div className="space-y-2">
          <Label htmlFor="jira-transition-comment">
            {t('jira.transitions.comment', 'Comment')}
          </Label>
          <Textarea
            id="jira-transition-comment"
            autoFocus={!requirement.resolution}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            aria-required
            {...commentField.props}
            disabled={pending}
            rows={3}
          />
          {commentField.hint}
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onBack} disabled={pending}>
          {t('jira.transitions.back', 'Back')}
        </Button>
        <Button type="submit" size="sm" disabled={pending}>
          {t('jira.transitions.apply', 'Change status')}
        </Button>
      </div>
    </form>
  )
}
