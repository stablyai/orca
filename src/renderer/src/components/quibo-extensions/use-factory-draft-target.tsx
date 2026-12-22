import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import type {
  FactoryDraftTarget,
  FactoryTargets
} from '../diff-comments/diff-comment-factory-target'

// '@' cannot appear in an agent name, so this never collides with a real target.
const NOTE_TARGET = '@note'

export type FactoryDraftSubmit = (body: string, target?: FactoryDraftTarget) => Promise<boolean>
export type FactoryTargetLoader = () => Promise<FactoryTargets | null>

/** Lets a diff comment draft go to a factory agent, now or queued for review, instead of a note. */
export function useFactoryDraftTarget({
  loadTargets,
  submitNote,
  noteLabel,
  noteBusyLabel,
  submitting
}: {
  loadTargets: FactoryTargetLoader | undefined
  submitNote: FactoryDraftSubmit
  noteLabel: string | undefined
  noteBusyLabel: string | undefined
  submitting: boolean
}) {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [factory, setFactory] = useState<FactoryTargets | null>(null)
  const [targetName, setTargetName] = useState(NOTE_TARGET)
  const loadTargetsRef = useRef(loadTargets)
  useEffect(() => {
    void loadTargetsRef.current?.().then((loaded) => {
      if (mountedRef.current) {
        setFactory(loaded)
      }
    })
  }, [mountedRef])
  const target =
    factory && targetName !== NOTE_TARGET
      ? { name: targetName, ticketId: factory.ticketId }
      : undefined

  return {
    submitLabel: target
      ? t(
          'auto.components.diff.comments.DiffCommentPopover.sendToFactoryAgent',
          'Send to Factory Agent'
        )
      : noteLabel,
    submittingLabel: target
      ? t('auto.components.diff.comments.DiffCommentPopover.sendingToFactoryAgent', 'Sending...')
      : noteBusyLabel,
    onSubmit: (body: string) => submitNote(body, target && { ...target, queue: false }),
    targetPicker: factory && (
      // Inline rather than a dropdown: a portal click reads as outside the card and cancels it.
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        size="sm"
        className="max-w-full flex-wrap"
        aria-label={t('auto.components.diff.comments.DiffCommentPopover.factoryTarget', 'Send to')}
        value={targetName}
        onValueChange={(value) => value && setTargetName(value)}
        disabled={submitting}
      >
        <ToggleGroupItem value={NOTE_TARGET}>
          {t('auto.components.diff.comments.DiffCommentPopover.factoryTargetNote', 'Note')}
        </ToggleGroupItem>
        {factory.agents.map((agent) => (
          <ToggleGroupItem key={agent.name} value={agent.name}>
            {agent.role === 'architect'
              ? t(
                  'auto.components.diff.comments.DiffCommentPopover.factoryTargetArchitect',
                  'Architect'
                )
              : agent.name}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    ),
    queueForReview: target && ((body: string) => submitNote(body, { ...target, queue: true }))
  }
}

export function FactoryQueueButton({
  disabled,
  onClick
}: {
  disabled: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button type="button" variant="outline" size="sm" onClick={onClick} disabled={disabled}>
      {t('auto.components.diff.comments.DiffCommentPopover.addToReview', 'Add to Review')}
    </Button>
  )
}
