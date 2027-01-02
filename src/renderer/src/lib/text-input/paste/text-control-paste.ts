import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { getUtf8ChunkEndIndex } from '#shared/text/utf8-byte-limits'
import { clampToMaxLength, toStoredLineBreaks } from './text-control-max-length'
import {
  createTextControlCancelledResult,
  createTextControlPastedResult,
  createTextControlRejectedResult,
  getTextControlPasteSource
} from './text-control-paste-diagnostics'
import {
  measurePastePayloadMetadata,
  measurePastePayloadMetadataWithYield
} from './paste-payload-metadata'
import {
  TEXT_CONTROL_PASTE_CHUNK_MAX_BYTES,
  TEXT_CONTROL_PASTE_DIRECT_MAX_BYTES,
  TEXT_CONTROL_PASTE_MAX_BYTES,
  TEXT_CONTROL_PASTE_MEASURE_YIELD_CODE_UNITS,
  type TextControlPasteByteLengthMeasurement,
  type TextControlPasteOptions,
  type TextControlPastePayloadMeasurement,
  type TextControlPasteResult,
  type TextControlPasteSource
} from './text-control-paste-model'

const pendingTextControlPastes = new WeakMap<
  HTMLInputElement | HTMLTextAreaElement,
  Promise<void>
>()

export function measureTextControlPasteByteLength(
  text: string,
  options: { stopAfterBytes?: number } = {}
): TextControlPasteByteLengthMeasurement {
  const { byteLength, exceededLimit } = measurePastePayloadMetadata(text, options)
  return { byteLength, exceededLimit }
}

export async function measureTextControlPasteByteLengthWithYield(
  text: string,
  options: {
    stopAfterBytes: number
    yieldAfterCodeUnits?: number
    yieldToEventLoop?: () => Promise<void>
  }
): Promise<TextControlPasteByteLengthMeasurement> {
  const { byteLength, exceededLimit } = await measurePastePayloadMetadataWithYield(text, {
    stopAfterBytes: options.stopAfterBytes,
    yieldAfterCodeUnits: options.yieldAfterCodeUnits ?? TEXT_CONTROL_PASTE_MEASURE_YIELD_CODE_UNITS,
    yieldToEventLoop: options.yieldToEventLoop
  })
  return { byteLength, exceededLimit }
}

async function measureTextControlPasteForExecution(
  text: string,
  options: Pick<
    TextControlPasteOptions,
    | 'directMaxBytes'
    | 'maxBytes'
    | 'measureYieldAfterCodeUnits'
    | 'measuredByteLength'
    | 'yieldToEventLoop'
  >
): Promise<TextControlPastePayloadMeasurement> {
  const maxBytes = options.maxBytes ?? TEXT_CONTROL_PASTE_MAX_BYTES
  if (options.measuredByteLength !== undefined) {
    return {
      byteLength: options.measuredByteLength,
      exceededLimit: options.measuredByteLength > maxBytes
    }
  }

  const directMaxBytes = options.directMaxBytes ?? TEXT_CONTROL_PASTE_DIRECT_MAX_BYTES
  const preflightLimit = Math.min(directMaxBytes, maxBytes)
  const preflightMeasurement = measurePastePayloadMetadata(text, {
    stopAfterBytes: preflightLimit
  })
  if (!preflightMeasurement.exceededLimit || preflightLimit === maxBytes) {
    return preflightMeasurement
  }

  return measurePastePayloadMetadataWithYield(text, {
    stopAfterBytes: maxBytes,
    yieldAfterCodeUnits: options.measureYieldAfterCodeUnits,
    yieldToEventLoop: options.yieldToEventLoop
  })
}

export function shouldHandleTextControlPaste(
  text: string,
  options: Pick<TextControlPasteOptions, 'directMaxBytes' | 'maxBytes' | 'measuredByteLength'> = {}
): boolean {
  if (!text) {
    return false
  }
  const maxBytes = options.maxBytes ?? TEXT_CONTROL_PASTE_MAX_BYTES
  const measurement =
    options.measuredByteLength === undefined
      ? measureTextControlPasteByteLength(text, { stopAfterBytes: maxBytes })
      : {
          byteLength: options.measuredByteLength,
          exceededLimit: options.measuredByteLength > maxBytes
        }
  const directMaxBytes = options.directMaxBytes ?? TEXT_CONTROL_PASTE_DIRECT_MAX_BYTES
  return measurement.exceededLimit || measurement.byteLength > directMaxBytes
}

function dispatchTextControlInputEvent(
  target: HTMLInputElement | HTMLTextAreaElement,
  data: string | null,
  inputType: string
): void {
  const event =
    typeof InputEvent === 'function'
      ? new InputEvent('input', {
          bubbles: true,
          cancelable: false,
          data,
          inputType
        })
      : new Event('input', { bubbles: true, cancelable: false })
  target.dispatchEvent(event)
}

function isTextControlPasteTargetAvailable(
  target: HTMLInputElement | HTMLTextAreaElement,
  canContinue: TextControlPasteOptions['canContinue']
): boolean {
  return (
    target.isConnected && !target.disabled && !target.readOnly && (canContinue?.(target) ?? true)
  )
}

function getSelectionRange(target: HTMLInputElement | HTMLTextAreaElement): {
  start: number
  end: number
} {
  const start = target.selectionStart ?? target.value.length
  const end = target.selectionEnd ?? start
  return {
    start: Math.min(start, end),
    end: Math.max(start, end)
  }
}

// Breaks at either end separate no pasted words, so a one-line field gets no space for them.
function trimEdgeLineBreaks(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && '\r\n'.includes(text[start])) {
    start += 1
  }
  while (end > start && '\r\n'.includes(text[end - 1])) {
    end -= 1
  }
  return text.slice(start, end)
}

/** Types dictated words as one step that Undo takes back; setRangeText leaves Undo with positions in text
 *  that is gone. False where typing would drop words: past maxLength, or in a number field. */
function typeIntoTextControl(
  target: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  start: number,
  end: number
): boolean {
  if (
    target.selectionStart === null ||
    target.ownerDocument.activeElement !== target ||
    clampToMaxLength(target, text, end - start) !== text
  ) {
    return false
  }
  // Even to the same place, this ends the step being typed, so Undo keeps the words before it.
  target.setSelectionRange(start, end)
  return target.ownerDocument.execCommand('insertText', false, text)
}

/** Inserts the whole text in one step. */
function insertDirectly(
  target: HTMLInputElement | HTMLTextAreaElement,
  insertText: string,
  storedText: string,
  { start, end }: { start: number; end: number },
  inputType: string
): void {
  if (inputType === 'insertText' && typeIntoTextControl(target, storedText, start, end)) {
    return
  }
  // setRangeText places the caret by the raw length, so convert line breaks first.
  target.setRangeText(storedText, start, end, 'end')
  dispatchTextControlInputEvent(target, insertText, inputType)
}

/** Email inputs lack setRangeText support, but Chromium can edit their native selection. */
function insertIntoEmailInput(
  target: HTMLInputElement | HTMLTextAreaElement,
  text: string
): boolean {
  const { ownerDocument } = target
  return (
    ownerDocument.activeElement === target && ownerDocument.execCommand('insertText', false, text)
  )
}

/** Inserts the chunk that starts at `textIndex` at the caret and returns where the next one starts. */
function insertNextChunk(
  target: HTMLInputElement | HTMLTextAreaElement,
  insertText: string,
  textIndex: number,
  chunkMaxBytes: number,
  source: TextControlPasteSource
): number {
  let nextIndex = getUtf8ChunkEndIndex(insertText, textIndex, chunkMaxBytes)
  if (insertText[nextIndex - 1] === '\r' && insertText[nextIndex] === '\n') {
    nextIndex += 1
  }
  const stored = toStoredLineBreaks(target, insertText.slice(textIndex, nextIndex))
  // Typing during a yield uses up room, so re-check before each chunk.
  const chunk = source === 'programmatic' ? stored : clampToMaxLength(target, stored, 0)
  const caret = target.selectionStart ?? target.value.length
  target.setRangeText(chunk, caret, caret, 'end')
  return chunk.length < stored.length ? insertText.length : nextIndex
}

function defaultNow(): number {
  return globalThis.performance?.now?.() ?? Date.now()
}

export function pasteTextIntoTextControl(
  target: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  options: TextControlPasteOptions = {}
): Promise<TextControlPasteResult> {
  return runKeyedSerializedOperation(pendingTextControlPastes, target, () =>
    executeTextControlPaste(target, text, options)
  )
}

async function executeTextControlPaste(
  target: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  options: TextControlPasteOptions
): Promise<TextControlPasteResult> {
  const source = getTextControlPasteSource(options.source)
  const now = options.now ?? defaultNow
  const startedAtMs = now()
  const getDurationMs = (): number => Math.max(0, now() - startedAtMs)
  const maxBytes = options.maxBytes ?? TEXT_CONTROL_PASTE_MAX_BYTES
  const directMaxBytes = options.directMaxBytes ?? TEXT_CONTROL_PASTE_DIRECT_MAX_BYTES
  const pastePayloadMeasurement = await measureTextControlPasteForExecution(text, {
    directMaxBytes,
    maxBytes,
    measuredByteLength: options.measuredByteLength,
    measureYieldAfterCodeUnits: options.measureYieldAfterCodeUnits,
    yieldToEventLoop: options.yieldToEventLoop
  })
  const { byteLength } = pastePayloadMeasurement
  const reject = (reason: 'empty' | 'target-unavailable' | 'too-large'): TextControlPasteResult =>
    createTextControlRejectedResult(reason, pastePayloadMeasurement, source, getDurationMs())
  if (byteLength === 0) {
    return reject('empty')
  }

  const chunkMaxBytes = options.chunkMaxBytes ?? TEXT_CONTROL_PASTE_CHUNK_MAX_BYTES
  const continuePaste = options.canContinue
  const inputType = options.inputType ?? 'insertFromPaste'
  const isEmailInput = target.type === 'email'

  if (pastePayloadMeasurement.exceededLimit || (isEmailInput && byteLength > directMaxBytes)) {
    return reject('too-large')
  }

  if (!isTextControlPasteTargetAvailable(target, continuePaste)) {
    return reject('target-unavailable')
  }

  const pasteFacts = {
    byteLength,
    hasControlSequences: pastePayloadMeasurement.hasControlSequences,
    lineCount: pastePayloadMeasurement.lineCount,
    source
  }
  try {
    target.focus()

    const { start, end } = getSelectionRange(target)
    const controlText = target.type === 'textarea' ? text : trimEdgeLineBreaks(text)
    // Trimmed dictation would still report 'pasted', skipping its clipboard fallback and losing the rest.
    const insertText =
      source === 'programmatic' ? controlText : clampToMaxLength(target, controlText, end - start)

    if (byteLength <= directMaxBytes) {
      const storedText = toStoredLineBreaks(target, insertText)
      if (!isEmailInput) {
        insertDirectly(target, insertText, storedText, { start, end }, inputType)
      } else if (!insertIntoEmailInput(target, text)) {
        return reject('target-unavailable')
      }
      return createTextControlPastedResult({
        ...pasteFacts,
        chunksWritten: 1,
        mode: 'direct',
        durationMs: getDurationMs()
      })
    }

    if (start !== end) {
      target.setRangeText('', start, end, 'end')
    }

    let chunksWritten = 0
    let textIndex = 0
    // Preserve literal text; chunking only yields between DOM mutations for responsiveness.
    while (textIndex < insertText.length) {
      if (!isTextControlPasteTargetAvailable(target, continuePaste)) {
        if (chunksWritten > 0 && target.isConnected) {
          dispatchTextControlInputEvent(target, null, inputType)
        }
        return createTextControlCancelledResult({
          ...pasteFacts,
          chunksWritten,
          durationMs: getDurationMs()
        })
      }

      textIndex = insertNextChunk(target, insertText, textIndex, chunkMaxBytes, source)
      chunksWritten += 1

      if (textIndex < insertText.length) {
        await (options.yieldToEventLoop ?? yieldToEventLoop)()
      }
    }

    dispatchTextControlInputEvent(target, null, inputType)
    return createTextControlPastedResult({
      ...pasteFacts,
      chunksWritten,
      mode: 'chunked',
      durationMs: getDurationMs()
    })
  } catch {
    return reject('target-unavailable')
  }
}
