import { textLeftAfterSubmission } from '#shared/native-chat/input/drafts/submitted-draft-text'
import { codePointWidthAt } from '#shared/text/surrogate-safe-text-slice'

export type ImeCompositionSelection = {
  readonly start: number
  readonly end: number
}

export type ImeCompositionState = {
  value: string
  selection: ImeCompositionSelection | null
  droppedAll: boolean
}

export type DeferredCompositionClear =
  | { readonly kind: 'all' }
  | { readonly kind: 'submitted'; readonly submitted: string }

const deferredCompositionClears = new Map<string, string>()

export function recordDeferredCompositionClear(scopeKey: string, submitted: string): void {
  deferredCompositionClears.set(scopeKey, submitted)
}

export function clearDeferredCompositionClear(scopeKey: string): void {
  deferredCompositionClears.delete(scopeKey)
}

export function beginImeComposition(
  scopeKey: string,
  input: {
    value: string
    selectionStart: number | null
    selectionEnd: number | null
  }
): ImeCompositionState {
  deferredCompositionClears.delete(scopeKey)
  return {
    value: input.value,
    selection:
      input.selectionStart !== null && input.selectionEnd !== null
        ? { start: input.selectionStart, end: input.selectionEnd }
        : null,
    droppedAll: false
  }
}

function compositionEditRange(
  base: string,
  settled: string,
  selection?: ImeCompositionSelection | null
): { from: number; to: number; composed: string } {
  if (selection) {
    const start = Math.max(0, Math.min(selection.start, base.length))
    const end = Math.max(start, Math.min(selection.end, base.length))
    const head = base.slice(0, start)
    const tail = base.slice(end)
    if (
      codePointWidthAt(base, start - 1) !== 2 &&
      codePointWidthAt(base, end - 1) !== 2 &&
      settled.length >= head.length + tail.length &&
      settled.startsWith(head) &&
      settled.endsWith(tail)
    ) {
      return {
        from: start,
        to: end,
        composed: settled.slice(start, settled.length - tail.length)
      }
    }
  }
  const limit = Math.min(base.length, settled.length)
  let prefix = 0
  while (prefix < limit && base[prefix] === settled[prefix]) {
    prefix += 1
  }
  if (
    prefix > 0 &&
    (codePointWidthAt(base, prefix - 1) === 2 || codePointWidthAt(settled, prefix - 1) === 2)
  ) {
    prefix -= 1
  }
  let suffix = 0
  while (
    suffix < limit - prefix &&
    base[base.length - 1 - suffix] === settled[settled.length - 1 - suffix]
  ) {
    suffix += 1
  }
  if (
    suffix > 0 &&
    (codePointWidthAt(base, base.length - suffix - 1) === 2 ||
      codePointWidthAt(settled, settled.length - suffix - 1) === 2)
  ) {
    suffix -= 1
  }
  return {
    from: prefix,
    to: base.length - suffix,
    composed: settled.slice(prefix, settled.length - suffix)
  }
}

/** After a clear suppressed by IME, preserve only the composed segment; compare both ends because the caret need not be at the end. */
export function imeComposedSegment(
  base: string,
  settled: string,
  selection?: ImeCompositionSelection | null
): string {
  return compositionEditRange(base, settled, selection).composed
}

/** Resolve the post-composition field text and caret after a clear was deferred while composing. */
export function resolveDeferredCompositionClear(
  clear: DeferredCompositionClear,
  base: string,
  settled: string,
  selection?: ImeCompositionSelection | null
): { value: string; caret: number } | null {
  const edit = compositionEditRange(base, settled, selection)
  if (clear.kind === 'all') {
    return { value: edit.composed, caret: edit.composed.length }
  }
  const kept = textLeftAfterSubmission(base, clear.submitted)
  if (!kept) {
    return null
  }
  const before = base.slice(kept.from, Math.max(kept.from, Math.min(edit.from, kept.to)))
  const after = base.slice(Math.min(kept.to, Math.max(edit.to, kept.from)), kept.to)
  return {
    value: `${before}${edit.composed}${after}`,
    caret: before.length + edit.composed.length
  }
}

export function settleDeferredCompositionClear(
  scopeKey: string,
  state: ImeCompositionState,
  settled: string
): { value: string; caret: number } | null {
  const submitted = deferredCompositionClears.get(scopeKey)
  deferredCompositionClears.delete(scopeKey)
  const droppedAll = state.droppedAll
  state.droppedAll = false
  if (submitted !== undefined) {
    return resolveDeferredCompositionClear(
      { kind: 'submitted', submitted },
      state.value,
      settled,
      state.selection
    )
  }
  if (!droppedAll) {
    return null
  }
  return resolveDeferredCompositionClear({ kind: 'all' }, state.value, settled, state.selection)
}

export function applyDeferredCompositionClear(
  scopeKey: string,
  state: ImeCompositionState,
  element: { value: string; setSelectionRange: (start: number, end: number) => void }
): boolean {
  const settled = settleDeferredCompositionClear(scopeKey, state, element.value)
  if (!settled) {
    return false
  }
  // Empty first: that is the dropped clear, so Undo forgets the sent text here too.
  element.value = ''
  element.value = settled.value
  element.setSelectionRange(settled.caret, settled.caret)
  return true
}
