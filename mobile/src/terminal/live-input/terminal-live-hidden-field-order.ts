import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { isAndroidUserAgent } from '../../platform/text-input/live-input-composing-range'
import type { TerminalLiveInputSelection } from './terminal-live-text-commit'
import { writeTerminalLiveInputText } from './terminal-live-input-text-write'
import { readLiveInputSelection } from './use-terminal-live-accessory-input-commit'

export type HiddenFieldOrderState = {
  readonly rawText: string
  readonly logicalText: string
  readonly displacedSuffix: string | null
  readonly multiPrepend: boolean
}

export function createHiddenFieldOrderState(text = ''): HiddenFieldOrderState {
  return { rawText: text, logicalText: text, displacedSuffix: null, multiPrepend: false }
}

export const EMPTY_HIDDEN_FIELD_ORDER_STATE: HiddenFieldOrderState = createHiddenFieldOrderState()

export type HiddenFieldOrderStep = {
  readonly state: HiddenFieldOrderState
  readonly logicalText: string
  readonly repairedFieldText: string | null
}

function singleInsertionInto(previous: string, next: string): string | null {
  if (next.length <= previous.length) {
    return null
  }
  let prefix = 0
  while (prefix < previous.length && previous.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < previous.length - prefix &&
    previous.charCodeAt(previous.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1
  }
  if (prefix + suffix !== previous.length) {
    return null
  }
  return next.slice(prefix, next.length - suffix)
}

function resolveMultiPrependEdit(previous: HiddenFieldOrderState, rawText: string): string | null {
  const suffix = previous.displacedSuffix
  if (
    !suffix ||
    !previous.multiPrepend ||
    !rawText.endsWith(suffix) ||
    !previous.rawText.endsWith(suffix)
  ) {
    return null
  }
  // Compare only the prefix before displacedSuffix so edits cannot bleed into suffix.
  const prevPrefix = previous.rawText.slice(0, previous.rawText.length - suffix.length)
  const nextPrefix = rawText.slice(0, rawText.length - suffix.length)
  if (nextPrefix.length > prevPrefix.length) {
    const inserted = singleInsertionInto(prevPrefix, nextPrefix)
    return inserted !== null ? previous.logicalText + inserted : null
  }
  if (nextPrefix.length < prevPrefix.length) {
    const deleted = singleInsertionInto(nextPrefix, prevPrefix)
    if (
      deleted !== null &&
      previous.logicalText.endsWith(deleted) &&
      previous.logicalText.length - deleted.length >= suffix.length
    ) {
      return previous.logicalText.slice(0, previous.logicalText.length - deleted.length)
    }
  }
  return null
}

function settleDisplacedState(
  rawText: string,
  logicalText: string,
  displacedSuffix: string,
  multiPrepend: boolean,
  composing: boolean | undefined
): HiddenFieldOrderStep {
  if (composing !== true) {
    return {
      state: { rawText: logicalText, logicalText, displacedSuffix: null, multiPrepend: false },
      logicalText,
      repairedFieldText: logicalText === rawText ? null : logicalText
    }
  }
  return {
    state: { rawText, logicalText, displacedSuffix, multiPrepend },
    logicalText,
    repairedFieldText: null
  }
}

// A hidden non-interactive field has no user caret placement: an insertion that prepends before
// prior text with the caret at/before the inserted chunk is an Android IME/WebView caret-at-0 reset.
export function resolveHiddenFieldOrderStep(
  previous: HiddenFieldOrderState,
  input: {
    readonly rawText: string
    readonly selection: TerminalLiveInputSelection | null
    readonly composing?: boolean
    readonly inputType?: string
  }
): HiddenFieldOrderStep {
  const { rawText, selection, composing, inputType } = input
  if (rawText.length === 0) {
    return {
      state: EMPTY_HIDDEN_FIELD_ORDER_STATE,
      logicalText: '',
      repairedFieldText: null
    }
  }

  const isReplacementOrDelete =
    inputType === 'insertReplacementText' || inputType?.startsWith('delete') === true
  if (isReplacementOrDelete) {
    if (previous.displacedSuffix) {
      if (rawText === previous.displacedSuffix) {
        return {
          state: { rawText, logicalText: rawText, displacedSuffix: null, multiPrepend: false },
          logicalText: rawText,
          repairedFieldText: null
        }
      }
      const editedLogical = resolveMultiPrependEdit(previous, rawText)
      if (editedLogical !== null) {
        return settleDisplacedState(
          rawText,
          editedLogical,
          previous.displacedSuffix,
          previous.multiPrepend,
          composing
        )
      }
      if (rawText.endsWith(previous.displacedSuffix)) {
        const prefix = rawText.slice(0, rawText.length - previous.displacedSuffix.length)
        const logicalText = previous.displacedSuffix + prefix
        return settleDisplacedState(
          rawText,
          logicalText,
          previous.displacedSuffix,
          false,
          composing
        )
      }
    }
    return {
      state: { rawText, logicalText: rawText, displacedSuffix: null, multiPrepend: false },
      logicalText: rawText,
      repairedFieldText: null
    }
  }

  const insertedLength = rawText.length - previous.rawText.length
  const isPrependAtZero =
    previous.rawText.length > 0 &&
    insertedLength > 0 &&
    rawText.endsWith(previous.rawText) &&
    (!rawText.startsWith(previous.rawText) ||
      previous.rawText + rawText.slice(0, insertedLength) === rawText) &&
    selection !== null &&
    selection.start <= selection.end &&
    selection.end <= insertedLength

  if (isPrependAtZero) {
    const inserted = rawText.slice(0, insertedLength)
    const logicalText = previous.logicalText + inserted
    if (composing === true) {
      return {
        state: {
          rawText,
          logicalText,
          displacedSuffix: previous.displacedSuffix ?? previous.rawText,
          multiPrepend: previous.displacedSuffix !== null
        },
        logicalText,
        repairedFieldText: null
      }
    }
    return {
      state: { rawText: logicalText, logicalText, displacedSuffix: null, multiPrepend: false },
      logicalText,
      repairedFieldText: logicalText
    }
  }

  if (previous.displacedSuffix) {
    if (rawText === previous.rawText) {
      return settleDisplacedState(
        rawText,
        previous.logicalText,
        previous.displacedSuffix,
        previous.multiPrepend,
        composing
      )
    }
    if (rawText === previous.displacedSuffix) {
      return {
        state: { rawText, logicalText: rawText, displacedSuffix: null, multiPrepend: false },
        logicalText: rawText,
        repairedFieldText: null
      }
    }
    if (rawText.endsWith(previous.displacedSuffix)) {
      const editedLogical = resolveMultiPrependEdit(previous, rawText)
      const logicalText =
        editedLogical ??
        previous.displacedSuffix +
          rawText.slice(0, rawText.length - previous.displacedSuffix.length)
      return settleDisplacedState(
        rawText,
        logicalText,
        previous.displacedSuffix,
        editedLogical !== null && previous.multiPrepend,
        composing
      )
    }
  }

  return {
    state: { rawText, logicalText: rawText, displacedSuffix: null, multiPrepend: false },
    logicalText: rawText,
    repairedFieldText: null
  }
}

export function applyHiddenLiveInputOrder({
  fieldHidden,
  orderRef,
  liveInputRef,
  nativeEvent,
  updateLiveInputCapture
}: {
  readonly fieldHidden: boolean
  readonly orderRef: RefObject<HiddenFieldOrderState>
  readonly liveInputRef: RefObject<TextInputInstance | null>
  readonly nativeEvent: {
    readonly text: string
    readonly isComposing?: boolean
    readonly inputType?: string
  }
  readonly updateLiveInputCapture: (text: string) => void
}): string {
  if (!fieldHidden || !isAndroidUserAgent()) {
    updateLiveInputCapture(nativeEvent.text)
    return nativeEvent.text
  }
  const selection = readLiveInputSelection(liveInputRef.current, nativeEvent.text)
  const orderStep = resolveHiddenFieldOrderStep(orderRef.current, {
    rawText: nativeEvent.text,
    selection,
    composing: nativeEvent.isComposing,
    inputType: nativeEvent.inputType
  })
  if (orderStep.repairedFieldText !== null) {
    const repaired = orderStep.repairedFieldText
    writeTerminalLiveInputText(liveInputRef, repaired, {
      start: repaired.length,
      end: repaired.length
    })
    updateLiveInputCapture(repaired)
  } else {
    // Keep React's controlled value aligned with the raw DOM string during displaced composition.
    updateLiveInputCapture(nativeEvent.text)
    // Repair a collapsed caret-at-0 after reading selection (never preempts prepend detection).
    if (
      nativeEvent.isComposing !== true &&
      selection !== null &&
      selection.start === 0 &&
      selection.end === 0 &&
      nativeEvent.text.length > 0
    ) {
      const node = liveInputRef.current
      if (node && 'setSelectionRange' in node && typeof node.setSelectionRange === 'function') {
        try {
          node.setSelectionRange(nativeEvent.text.length, nativeEvent.text.length)
        } catch {}
      }
    }
  }
  orderRef.current = orderStep.state
  return orderStep.logicalText
}
