import React, { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Check, Undo2 } from 'lucide-react'
import { formatKeybinding, formatKeybindingChords } from '#shared/keybindings/formatting'
import { isDoubleTapBinding } from '#shared/keybindings/normalization'
import type { KeybindingActionId, KeybindingInput } from '#shared/keybindings/types'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import { cn } from '../../../lib/class-names'
import { Button } from '../../ui/button'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { processShortcutRecorderKeyDown } from './shortcut-recorder-keydown'

type ShortcutRecorderButtonProps = {
  actionId: KeybindingActionId
  title: string
  platform: NodeJS.Platform
  isDigitIndex: boolean
  // The chord or sequence this button edits, or null for the transient "add a new binding" slot.
  binding: string | null
  bindingIndex: number
  bindingCount: number
  recording: boolean
  isAppendSlot?: boolean
  /** Menu-row sizing: plain-text keys instead of key caps. */
  compact?: boolean
  onStartRecording: (actionId: KeybindingActionId, index: number) => void
  onCancelRecording: () => void
  onCapture: (actionId: KeybindingActionId, input: KeybindingInput) => void
  onCaptureSequence?: (actionId: KeybindingActionId, binding: string) => Promise<boolean> | void
  onReportError?: (actionId: KeybindingActionId, message: string) => void
  onClearError: (actionId: KeybindingActionId) => void
}

// Digit-index actions store a representative chord but fire for 1–9; display the full range.
function toDigitRangeKeys(keys: string[]): string[] {
  const last = keys.at(-1)
  if (last === undefined || !/^[1-9]$/.test(last)) {
    return keys
  }
  return [...keys.slice(0, -1), `${last}–9`]
}

function RecorderDraftActions({
  onUndo,
  onSave
}: {
  onUndo: () => void
  onSave: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t('settings.shortcuts.undoRecordedChord', 'Remove last key')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onUndo}
          >
            <Undo2 className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {t('settings.shortcuts.undoRecordedChord', 'Remove last key')}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-xs"
            variant="secondary"
            aria-label={t('settings.shortcuts.saveRecordedShortcut', 'Save shortcut')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onSave}
          >
            <Check className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {t('settings.shortcuts.saveRecordedShortcut', 'Save shortcut')}
        </TooltipContent>
      </Tooltip>
    </>
  )
}

function RecorderButtonContent({
  recording,
  hasDraftChords,
  displayedBinding,
  compact,
  isDigitIndex,
  keys,
  chords
}: {
  recording: boolean
  hasDraftChords: boolean
  displayedBinding: string | null
  compact: boolean
  isDigitIndex: boolean
  keys: string[]
  chords: string[][] | undefined
}): React.JSX.Element {
  const t = useTranslate()
  if ((recording && !hasDraftChords) || displayedBinding === null) {
    return (
      <span className={compact ? 'whitespace-nowrap' : 'px-1 text-muted-foreground'}>
        {recording || !compact
          ? t('auto.components.settings.ShortcutRecorderButton.f5ed5dcbf6', 'Press keys…')
          : t('auto.components.settings.ShortcutRecorderButton.152e0bcd64', 'Add shortcut')}
      </span>
    )
  }
  if (compact) {
    return (
      <ShortcutKeyCombo
        keys={keys}
        chords={chords}
        doubleTap={isDoubleTapBinding(displayedBinding)}
        className="gap-0 whitespace-nowrap"
        keyCapClassName="min-w-0 border-0 bg-transparent p-0 text-2xs font-medium text-current shadow-none"
        separatorClassName="text-2xs"
      />
    )
  }
  return (
    <span className="flex flex-wrap items-center justify-end gap-1.5 overflow-hidden">
      <ShortcutKeyCombo
        keys={isDigitIndex ? toDigitRangeKeys(keys) : keys}
        chords={isDigitIndex ? undefined : chords}
        doubleTap={isDoubleTapBinding(displayedBinding)}
        className="@max-[416px]/shortcut-row:flex-wrap @max-[416px]/shortcut-row:justify-end"
      />
    </span>
  )
}

function useRecorderLabels({
  recording,
  isAppendSlot,
  binding,
  bindingIndex,
  bindingCount,
  title
}: {
  recording: boolean
  isAppendSlot: boolean
  binding: string | null
  bindingIndex: number
  bindingCount: number
  title: string
}): { recorderLabel: string; tooltipLabel: string } {
  const t = useTranslate()
  const recorderLabel = recording
    ? t(
        'auto.components.settings.ShortcutRecorderButton.1a13bb054d',
        'Press shortcut keys for {{value0}}. Escape cancels.',
        { value0: title }
      )
    : isAppendSlot || binding === null
      ? t(
          'auto.components.settings.ShortcutRecorderButton.3732775d74',
          'Add shortcut for {{value0}}',
          { value0: title }
        )
      : bindingCount <= 1
        ? t(
            'auto.components.settings.ShortcutRecorderButton.88764af2c1',
            'Change shortcut for {{value0}}',
            { value0: title }
          )
        : t(
            'auto.components.settings.ShortcutRecorderButton.30feb099d6',
            'Change shortcut {{value0}} of {{value1}} for {{value2}}',
            { value0: String(bindingIndex + 1), value1: String(bindingCount), value2: title }
          )

  const tooltipLabel = recording
    ? t('auto.components.settings.ShortcutRecorderButton.5d982a2a1f', 'Listening for shortcut')
    : isAppendSlot || binding === null
      ? t('auto.components.settings.ShortcutRecorderButton.152e0bcd64', 'Add shortcut')
      : t('auto.components.settings.ShortcutRecorderButton.5bd56445da', 'Change shortcut')

  return { recorderLabel, tooltipLabel }
}

export function ShortcutRecorderButton({
  actionId,
  title,
  platform,
  isDigitIndex,
  binding,
  bindingIndex,
  bindingCount,
  recording,
  isAppendSlot = false,
  compact = false,
  onStartRecording,
  onCancelRecording,
  onCapture,
  onCaptureSequence,
  onReportError,
  onClearError
}: ShortcutRecorderButtonProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const recordButtonRef = useRef<HTMLButtonElement | null>(null)
  const doubleTapDetectorRef = useRef<ModifierDoubleTapDetector | null>(null)
  if (!doubleTapDetectorRef.current) {
    doubleTapDetectorRef.current = new ModifierDoubleTapDetector()
  }
  const [recordedChords, setRecordedChords] = useState<string[]>([])
  const activeRecordedChords = recording ? recordedChords : []
  const supportsSequenceRecording = !compact && !isDigitIndex && onCaptureSequence !== undefined

  useEffect(() => {
    if (recording) {
      recordButtonRef.current?.focus()
    } else {
      // Stale taps must not survive into the next recording session.
      doubleTapDetectorRef.current?.reset()
    }
    // ShortcutsPane owns the global recorder-focus flag across rows.
  }, [recording])

  // Leave the row error in place so it can still be read or copied; Esc or the next recording clears it.
  const cancelIfClickedAway = useEffectEvent((event: MouseEvent): void => {
    if (event.target instanceof Node && containerRef.current?.contains(event.target) === true) {
      return
    }
    if (
      !(document.activeElement instanceof Node) ||
      containerRef.current?.contains(document.activeElement) !== true
    ) {
      setRecordedChords([])
      onCancelRecording()
    }
  })

  useEffect(() => {
    if (!recording) {
      return
    }
    window.addEventListener('click', cancelIfClickedAway, true)
    return () => window.removeEventListener('click', cancelIfClickedAway, true)
  }, [recording])

  const commitRecordedChords = async (chords: readonly string[]): Promise<void> => {
    if (chords.length === 0 || !onCaptureSequence) {
      return
    }
    const focused = document.activeElement
    const ownedFocus = focused && containerRef.current?.contains(focused)
    onClearError(actionId)
    const saved = await onCaptureSequence(actionId, chords.join(' '))
    if (saved === false) {
      return
    }
    setRecordedChords((current) => (current === chords ? [] : current))
    // Removing the focused Save button returns focus to the body.
    if (
      ownedFocus &&
      (document.activeElement === focused ||
        (!focused.isConnected && document.activeElement === document.body))
    ) {
      recordButtonRef.current?.focus({ preventScroll: true })
    }
  }

  const handleContainerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!recording || event.target === recordButtonRef.current) {
      return
    }
    const noModifiers = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    if (event.key === 'Escape' && noModifiers) {
      event.preventDefault()
      event.stopPropagation()
      doubleTapDetectorRef.current?.reset()
      setRecordedChords([])
      onClearError(actionId)
      onCancelRecording()
      recordButtonRef.current?.focus()
    }
  }

  const handleContainerBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (!recording) {
      return
    }
    // Preserve the draft while focus moves between the recorder and its Undo/Save actions.
    if (
      event.relatedTarget instanceof Node &&
      containerRef.current?.contains(event.relatedTarget) !== true
    ) {
      setRecordedChords([])
      onCancelRecording()
    }
  }

  const handleRecordKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        setRecordedChords([])
        onStartRecording(actionId, bindingIndex)
      }
      return
    }
    processShortcutRecorderKeyDown({
      event,
      actionId,
      platform,
      supportsSequenceRecording,
      recordedChords: activeRecordedChords,
      doubleTapDetector: doubleTapDetectorRef.current,
      setRecordedChords,
      onCancelRecording,
      onCapture,
      onReportError,
      onClearError
    })
  }

  const handleRecordKeyUp = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (activeRecordedChords.length > 0) {
      return
    }
    doubleTapDetectorRef.current?.process(
      toModifierDoubleTapEvent({
        type: 'keyUp',
        code: event.code,
        key: event.key,
        shift: event.shiftKey,
        control: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey
      }),
      Date.now()
    )
  }

  const { recorderLabel, tooltipLabel } = useRecorderLabels({
    recording,
    isAppendSlot,
    binding,
    bindingIndex,
    bindingCount,
    title
  })

  const displayedBinding =
    recording && activeRecordedChords.length > 0 ? activeRecordedChords.join(' ') : binding
  const keys = displayedBinding === null ? [] : formatKeybinding(displayedBinding, platform)
  const chords =
    displayedBinding === null ? undefined : formatKeybindingChords(displayedBinding, platform)
  const showDraftActions = recording && supportsSequenceRecording && activeRecordedChords.length > 0

  return (
    <div
      ref={containerRef}
      data-shortcut-recorder-active={recording ? '' : undefined}
      onKeyDown={handleContainerKeyDown}
      onBlur={handleContainerBlur}
      className="inline-flex items-center gap-1"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={recordButtonRef}
            type="button"
            aria-label={recorderLabel}
            aria-pressed={recording}
            data-shortcut-recorder=""
            data-shortcut-recorder-active={recording ? '' : undefined}
            onClick={() => {
              if (!recording) {
                setRecordedChords([])
                onStartRecording(actionId, bindingIndex)
              }
            }}
            onKeyDown={handleRecordKeyDown}
            onKeyUp={handleRecordKeyUp}
            className={cn(
              'flex items-center justify-end overflow-hidden rounded-md border text-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
              compact
                ? 'h-5 min-w-9 shrink-0 px-1.5 text-2xs text-muted-foreground'
                : 'min-h-7 min-w-[5.5rem] max-w-[16rem] gap-1.5 px-2 py-1 @max-[416px]/shortcut-row:h-auto @max-[416px]/shortcut-row:min-w-0 @max-[416px]/shortcut-row:max-w-full',
              recording && 'border-ring bg-accent text-accent-foreground ring-[3px] ring-ring/30',
              !recording &&
                !compact &&
                'border-transparent hover:border-border/70 hover:bg-background',
              !recording &&
                compact &&
                'border-border/80 hover:border-muted-foreground/60 hover:text-foreground focus-visible:text-foreground',
              !recording && compact && binding === null && 'border-dashed border-border'
            )}
          >
            <RecorderButtonContent
              recording={recording}
              hasDraftChords={activeRecordedChords.length > 0}
              displayedBinding={displayedBinding}
              compact={compact}
              isDigitIndex={isDigitIndex}
              keys={keys}
              chords={chords}
            />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {tooltipLabel}
        </TooltipContent>
      </Tooltip>
      {showDraftActions ? (
        <RecorderDraftActions
          onUndo={() => {
            onClearError(actionId)
            setRecordedChords((prev) => prev.slice(0, -1))
            recordButtonRef.current?.focus()
          }}
          onSave={() => void commitRecordedChords(activeRecordedChords)}
        />
      ) : null}
    </div>
  )
}
