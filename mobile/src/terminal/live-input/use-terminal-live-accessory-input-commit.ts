import { useCallback, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import {
  getTerminalLiveAccessoryBytesDecision,
  getTerminalLiveAccessoryLocalEditText,
  terminalLiveAccessoryInputEndsLine,
  type TerminalLiveInputSelection
} from './terminal-live-text-commit'
import type { TerminalLiveAccessoryInput } from './terminal-live-accessory-input'
import type { TerminalLiveInputSender } from './terminal-live-input-sender'
import { writeTerminalLiveInputText } from './terminal-live-input-text-write'
import { normalizeTerminalTextInput } from './terminal-text-input-normalization'
import type { HiddenFieldOrderState } from './terminal-live-hidden-field-order'

export type TerminalLiveAccessoryInputCommitResult =
  | { readonly kind: 'allow-raw' }
  | { readonly kind: 'handled' }
  | { readonly kind: 'suppress-raw' }

type TerminalLiveAccessoryInputCommitOptions = {
  readonly activeHandle: string | null
  readonly appOwnsCaretKeys?: (handle: string) => boolean
  readonly applyLiveInputMirror: (
    handle: string,
    fieldText: string,
    composing?: boolean
  ) => Promise<boolean>
  readonly clearPendingLiveInputCommit: () => void
  readonly endLiveInputSessionThenSend: TerminalLiveInputSender
  readonly heldLiveInputTextRef: RefObject<string>
  readonly hiddenFieldOrderRef?: RefObject<HiddenFieldOrderState>
  readonly liveInputComposingRef: RefObject<boolean | undefined>
  readonly liveInputRef: RefObject<TextInputInstance | null>
  readonly liveInputTextRef: RefObject<string>
  readonly onInteraction: () => void
  readonly pendingLiveInputHandleRef: RefObject<string | null>
  readonly queueLiveInputControl: TerminalLiveInputSender
  readonly sentLiveInputTextRef: RefObject<string>
  readonly setLiveInputCapture: (text: string) => void
}

// The RN-Web ref is the field itself, so its caret is current even when an edit kept the offsets
// and fired no selection event; native refs expose no caret, so edit at the end.
export function readLiveInputSelection(
  node: TextInputInstance | null,
  fieldText: string
): TerminalLiveInputSelection | null {
  if (
    !node ||
    !('selectionStart' in node) ||
    !('selectionEnd' in node) ||
    typeof node.selectionStart !== 'number' ||
    typeof node.selectionEnd !== 'number'
  ) {
    return { start: fieldText.length, end: fieldText.length }
  }
  // A field that no longer holds the mirrored text would delete at an unrelated offset.
  if (!('value' in node) || node.value !== fieldText) {
    return null
  }
  return { start: node.selectionStart, end: node.selectionEnd }
}

export function isLiveInputCaretAtFieldEnd(
  liveInputRef: RefObject<TextInputInstance | null>,
  liveInputTextRef: RefObject<string>
): boolean {
  const fieldText = liveInputTextRef.current
  const selection = readLiveInputSelection(liveInputRef.current, fieldText)
  return !selection || (selection.start === fieldText.length && selection.end === fieldText.length)
}

/** Keeps accessory edits local and orders terminal controls after pending text has been sent. */
export function useTerminalLiveAccessoryInputCommit({
  activeHandle,
  appOwnsCaretKeys,
  applyLiveInputMirror,
  clearPendingLiveInputCommit,
  endLiveInputSessionThenSend,
  heldLiveInputTextRef,
  hiddenFieldOrderRef,
  liveInputComposingRef,
  liveInputRef,
  liveInputTextRef,
  onInteraction,
  pendingLiveInputHandleRef,
  queueLiveInputControl,
  sentLiveInputTextRef,
  setLiveInputCapture
}: TerminalLiveAccessoryInputCommitOptions): (
  input: TerminalLiveAccessoryInput
) => Promise<TerminalLiveAccessoryInputCommitResult> {
  return useCallback(
    async (input: TerminalLiveAccessoryInput): Promise<TerminalLiveAccessoryInputCommitResult> => {
      if (!activeHandle) {
        return { kind: 'allow-raw' }
      }
      onInteraction()
      const ownsPendingState = pendingLiveInputHandleRef.current === activeHandle
      if (pendingLiveInputHandleRef.current && !ownsPendingState) {
        clearPendingLiveInputCommit()
      }
      const heldText = ownsPendingState ? heldLiveInputTextRef.current : ''
      const sentText = ownsPendingState ? sentLiveInputTextRef.current : ''
      const decision = getTerminalLiveAccessoryBytesDecision({
        ...input,
        forwardDelete:
          liveInputComposingRef.current !== true &&
          appOwnsCaretKeys?.(activeHandle) === true &&
          isLiveInputCaretAtFieldEnd(liveInputRef, liveInputTextRef),
        heldText,
        sentText
      })
      const { requireInteractivePrompt } = input
      const enqueue = requireInteractivePrompt ? { requireInteractivePrompt } : undefined
      switch (decision.kind) {
        case 'send-now': {
          // Line-ending controls also end the field session so later input cannot reuse stale text.
          const sent = await (terminalLiveAccessoryInputEndsLine(input.bytes, {
            verbatim: input.verbatim
          })
            ? endLiveInputSessionThenSend(activeHandle, input.bytes, undefined, enqueue)
            : queueLiveInputControl(activeHandle, input.bytes, undefined, enqueue))
          return sent ? { kind: 'handled' } : { kind: 'suppress-raw' }
        }
        case 'local-edit': {
          const displaced = hiddenFieldOrderRef?.current.displacedSuffix != null
          const fieldText = displaced
            ? hiddenFieldOrderRef.current.logicalText
            : liveInputTextRef.current
          const selection = displaced
            ? { start: fieldText.length, end: fieldText.length }
            : readLiveInputSelection(liveInputRef.current, fieldText)
          if (!selection) {
            return { kind: 'suppress-raw' }
          }
          const editedText = getTerminalLiveAccessoryLocalEditText({
            localEdit: decision.localEdit,
            fieldText,
            selection
          })
          const start = Math.max(0, Math.min(selection.start, fieldText.length))
          const cursor =
            decision.localEdit === 'backspace' && selection.start === selection.end
              ? start - (fieldText.length - editedText.length)
              : start
          const nextSelection = { start: cursor, end: cursor }
          // Accessory buttons emit no native edits; change the field so mirror diffs synchronize PTY echo.
          setLiveInputCapture(editedText)
          writeTerminalLiveInputText(liveInputRef, editedText, nextSelection)
          // Undefined composition enables Android’s timed heuristic hold.
          const sent = await applyLiveInputMirror(
            activeHandle,
            normalizeTerminalTextInput(editedText),
            liveInputComposingRef.current
          )
          return sent ? { kind: 'handled' } : { kind: 'suppress-raw' }
        }
        case 'commit-held-then-send': {
          const sent = await endLiveInputSessionThenSend(
            activeHandle,
            decision.bytes,
            undefined,
            enqueue
          )
          return sent ? { kind: 'handled' } : { kind: 'suppress-raw' }
        }
        default:
          decision satisfies never
          return { kind: 'handled' }
      }
    },
    [
      activeHandle,
      appOwnsCaretKeys,
      applyLiveInputMirror,
      clearPendingLiveInputCommit,
      endLiveInputSessionThenSend,
      heldLiveInputTextRef,
      hiddenFieldOrderRef,
      liveInputComposingRef,
      liveInputRef,
      liveInputTextRef,
      onInteraction,
      pendingLiveInputHandleRef,
      queueLiveInputControl,
      sentLiveInputTextRef,
      setLiveInputCapture
    ]
  )
}
