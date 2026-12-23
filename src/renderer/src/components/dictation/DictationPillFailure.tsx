import { useId, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { CircleAlert, X } from 'lucide-react'
import { dispatchDictationControl } from './dictation-control-events'
import type { DictationPillAnchor } from './dictation-pill-anchor'
import { openVoiceSettings, type DictationFailureKind } from './dictation-toasts'
import { returnDictationPillFocus, useDictationPillTabStops } from './use-dictation-pill-tab-stops'

const cancelDictation = (): void => dispatchDictationControl('cancel')

/** The pill's ✕: cancels a dictation, or discards a failed one's recording. */
export function DictationPillCloseButton({
  label,
  onClick = cancelDictation
}: {
  label: string
  onClick?: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={label} onClick={onClick}>
          <X className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** The error pill's row: it keeps the failed recording until Retry, ✕ or the next dictation. */
export function DictationPillFailure({
  kind,
  anchor
}: {
  kind: DictationFailureKind
  anchor: DictationPillAnchor | null
}) {
  const t = useTranslate()
  const messageId = useId()
  const rowRef = useRef<HTMLDivElement>(null)
  useDictationPillTabStops(rowRef, anchor)
  const press = (action: 'cancel' | 'retry'): void => {
    returnDictationPillFocus(rowRef.current, anchor)
    dispatchDictationControl(action)
  }
  const discardLabel = t(
    'auto.components.dictation.DictationPillFailure.discard',
    'Discard recording'
  )
  const message =
    kind === 'settings'
      ? t(
          'auto.components.dictation.DictationPillFailure.modelFailed',
          "Speech model couldn't load."
        )
      : t(
          'auto.components.dictation.DictationPillFailure.transcribeFailed',
          "Couldn't transcribe. Recording kept."
        )

  return (
    <div ref={rowRef} className="contents">
      <span id={messageId} role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {message}
      </span>
      <DictationPillCloseButton label={discardLabel} onClick={() => press('cancel')} />
      <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
      <span aria-hidden className="min-w-0 flex-1 truncate">
        {message}
      </span>
      {kind === 'settings' ? (
        <Button type="button" variant="ghost" size="xs" onClick={openVoiceSettings}>
          {t('auto.components.dictation.DictationPillFailure.openSettings', 'Open settings')}
        </Button>
      ) : null}
      <Button type="button" size="xs" aria-describedby={messageId} onClick={() => press('retry')}>
        {t('auto.components.dictation.DictationPillFailure.retry', 'Retry')}
      </Button>
    </div>
  )
}
