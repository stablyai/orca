import React from 'react'
import { cn } from '../../../lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

type ShortcutRowMessageProps = {
  platform: NodeJS.Platform
  isRecording: boolean
  error?: string
  warnings: readonly string[]
}

/** The live line under a row: an error, the recording hint, or conflict warnings. */
export function ShortcutRowMessage({
  platform,
  isRecording,
  error,
  warnings
}: ShortcutRowMessageProps): React.JSX.Element | null {
  const t = useTranslate()
  const doubleTapHint = platform === 'darwin' ? '⇧⇧' : '⇧ ⇧'
  const recordingMessage = t(
    'auto.components.settings.ShortcutCommandBlock.eb72c52c28',
    'Press a shortcut, or double-tap a modifier (e.g. {{value0}}). Esc cancels.',
    { value0: doubleTapHint }
  )
  const sequenceRecordingHint = t(
    'settings.shortcuts.recordingSequenceExtraHint',
    'Press another key to chain a sequence, Enter to save, or Backspace to undo.'
  )
  // A rejected chord keeps the recorder listening, so pair the error with a retry hint.
  const recordingHint = isRecording
    ? error
      ? t(
          'auto.components.settings.ShortcutCommandBlock.retryAfterError',
          'Press another shortcut, or Esc to cancel.'
        )
      : `${recordingMessage} ${sequenceRecordingHint}`
    : ''
  const warningMessage = !error && !isRecording ? warnings.join(' ') : ''

  if (!error && !recordingHint && !warningMessage) {
    return null
  }
  return (
    <span
      className={cn(
        'block whitespace-normal text-2xs leading-4',
        error || warningMessage ? 'text-destructive' : 'text-muted-foreground'
      )}
      aria-live="polite"
    >
      {/* Separate nodes so ending recording keeps the error text (and a selection on it) mounted. */}
      {error ? <span>{error}</span> : null}
      {recordingHint ? <span className={error ? 'ms-1' : undefined}>{recordingHint}</span> : null}
      {warningMessage}
    </span>
  )
}
