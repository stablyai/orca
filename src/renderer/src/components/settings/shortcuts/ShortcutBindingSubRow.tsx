import React from 'react'
import type { KeybindingActionId, KeybindingInput } from '../../../../../shared/keybindings/types'
import { ShortcutRecorderButton } from './ShortcutRecorderButton'
import { ShortcutRemoveButton } from './ShortcutRemoveButton'

type ShortcutBindingSubRowProps = {
  actionId: KeybindingActionId
  title: string
  platform: NodeJS.Platform
  isDigitIndex: boolean
  // The chord this row edits, or null for the transient "add a new binding" slot.
  binding: string | null
  bindingIndex: number
  bindingCount: number
  recording: boolean
  isAppendSlot?: boolean
  onStartRecording: (actionId: KeybindingActionId, index: number) => void
  onCancelRecording: () => void
  onCapture: (actionId: KeybindingActionId, input: KeybindingInput) => void
  onCaptureSequence?: (actionId: KeybindingActionId, binding: string) => Promise<boolean> | void
  onReportError?: (actionId: KeybindingActionId, message: string) => void
  onClearError: (actionId: KeybindingActionId) => void
  onRemove: (actionId: KeybindingActionId, index: number) => void
}

// Align extra bindings with the command row’s recorder.
export function ShortcutBindingSubRow({
  actionId,
  title,
  platform,
  isDigitIndex,
  binding,
  bindingIndex,
  bindingCount,
  recording,
  isAppendSlot = false,
  onStartRecording,
  onCancelRecording,
  onCapture,
  onCaptureSequence,
  onReportError,
  onClearError,
  onRemove
}: ShortcutBindingSubRowProps): React.JSX.Element {
  return (
    <div className="group/binding -mx-2 flex min-h-8 items-center gap-1 rounded-md py-0.5 pr-2 pl-7 transition-colors hover:bg-accent/30 @max-[416px]/shortcut-row:items-start @max-[416px]/shortcut-row:pl-2">
      <div className="min-w-0 flex-1" />
      {/* Reveal removal on hover/focus; reserve the append slot’s column to keep recorders aligned. */}
      {isAppendSlot ? (
        <span className="size-6 shrink-0" aria-hidden="true" />
      ) : (
        <div className="can-hover:opacity-0 shrink-0 transition-opacity group-hover/binding:opacity-100 group-focus-within/binding:opacity-100">
          <ShortcutRemoveButton
            actionId={actionId}
            title={title}
            bindingIndex={bindingIndex}
            onRemove={onRemove}
          />
        </div>
      )}
      <div className="min-w-0 max-w-full shrink-0 @max-[416px]/shortcut-row:shrink">
        <ShortcutRecorderButton
          actionId={actionId}
          title={title}
          platform={platform}
          isDigitIndex={isDigitIndex}
          binding={binding}
          bindingIndex={bindingIndex}
          bindingCount={bindingCount}
          recording={recording}
          isAppendSlot={isAppendSlot}
          onStartRecording={onStartRecording}
          onCancelRecording={onCancelRecording}
          onCapture={onCapture}
          onCaptureSequence={onCaptureSequence}
          onReportError={onReportError}
          onClearError={onClearError}
        />
      </div>
    </div>
  )
}
