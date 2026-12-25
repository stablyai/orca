import {
  emitPageAppInactive,
  hasPendingInactiveWork,
  onPendingInactiveWork
} from './bridge-app-inactive'
import {
  isPageConnectorReturnWaiting,
  onPageConnectorReturnWaitStart
} from './bridge-connector-return'

type EditableField = Element & { readonly readOnly?: boolean; readonly disabled?: boolean }

type TrackedField = { deref(): EditableField | undefined }

function fieldReference(field: EditableField): TrackedField {
  return typeof WeakRef === 'undefined' ? { deref: () => field } : new WeakRef(field)
}

const FIELDS = 'textarea, input, [contenteditable]:not([contenteditable="false"])'
const MODAL = '[aria-modal="true"]'

function unsentText(field: EditableField): string {
  if (!field.isConnected || field.readOnly === true || field.disabled === true) {
    return ''
  }
  const text = 'value' in field && typeof field.value === 'string' ? field.value : field.textContent
  return (text ?? '').trim()
}

export type PageSwapSafety = {
  // Answers one round. When a reload waits on it, the first input or opened sheet after a safe answer calls retract
  // once, so a slow page elsewhere cannot complete the round on this page's stale yes.
  answer(requestInFlight: boolean, retract: (() => void) | null): boolean
  // The app left; the earlier answer is already void.
  disarm(): void
  // The page moved to another screen: text typed on the one it left is no longer a draft here.
  navigated(): void
}

function opensModal(records: readonly MutationRecord[]): boolean {
  return records.some((record) =>
    record.type === 'attributes'
      ? record.target instanceof Element && record.target.matches(MODAL)
      : [...record.addedNodes].some(
          (node) =>
            node instanceof Element && (node.matches(MODAL) || node.querySelector(MODAL) !== null)
        )
  )
}

// Whether reloading onto a newer build now loses nothing: no draft, no sheet or dialog that may be partway through an
// action, and no request sent before the app left (an upload, a save) still unanswered.
// A draft is text the user typed: a page's own prefilled values (settings, an edit form) are not drafts, and React
// keeps a controlled field's defaultValue equal to its value, so comparing the two would hide every composer.
export function createPageSwapSafety(doc: Document): PageSwapSafety {
  // A detached search field can otherwise keep its entire sheet alive until the next resume.
  const refs = new WeakMap<EditableField, TrackedField>()
  const typed = new Map<TrackedField, string>()
  function remember(field: EditableField, text: string): void {
    let ref = refs.get(field)
    if (!ref) {
      ref = fieldReference(field)
      refs.set(field, ref)
    }
    typed.set(ref, text)
  }
  // Text of typed fields that left the document: a composer React remounts carries it into a node nobody typed in.
  const carried = new Set<string>()
  let armed: (() => void) | null = null
  let stopWaitStart: (() => void) | null = null
  let stopPendingWork: (() => void) | null = null
  const fire = (): void => {
    const retract = armed
    disarm()
    retract?.()
  }
  const observer =
    typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver((records) => opensModal(records) && fire())
  function disarm(): void {
    armed = null
    stopWaitStart?.()
    stopWaitStart = null
    stopPendingWork?.()
    stopPendingWork = null
    observer?.disconnect()
  }
  doc.addEventListener(
    'input',
    (event) => {
      if (event.target instanceof Element) {
        remember(event.target, unsentText(event.target))
      }
      fire()
    },
    true
  )
  function hasDraft(): boolean {
    for (const [ref, text] of typed) {
      const field = ref.deref()
      if (!field?.isConnected) {
        typed.delete(ref)
        if (field) {
          refs.delete(field)
        }
        if (text !== '') {
          carried.add(text)
        }
      }
    }
    const fields: EditableField[] = [...doc.querySelectorAll(FIELDS)]
    return fields.some((field) => {
      const text = unsentText(field)
      // A matched field takes the draft over, so it is tracked as typed from here on.
      if (text !== '' && carried.delete(text)) {
        remember(field, text)
      }
      return text !== '' && refs.has(field)
    })
  }
  return {
    answer: (requestInFlight, retract) => {
      disarm()
      const safe = !requestInFlight && !hasDraft() && doc.querySelector(MODAL) === null
      if (safe && retract !== null) {
        armed = retract
        stopWaitStart = onPageConnectorReturnWaitStart(fire)
        stopPendingWork = onPendingInactiveWork(fire)
        observer?.observe(doc, { subtree: true, childList: true, attributeFilter: ['aria-modal'] })
      }
      return safe
    },
    disarm,
    navigated: () => carried.clear()
  }
}

export type BridgeAppPresence = {
  acceptAppInactive: () => void
  acceptAppResumed: (round: number, reloading: boolean) => void
  navigated: () => void
  disarm: () => void
}

/** Tracks in-flight requests across app-backgrounding and answers resume swap-safety rounds. */
export function createBridgeAppPresence(args: {
  requestIds: () => readonly string[]
  hasRequest: (id: string) => boolean
  notifySwapSafe: (safe: boolean, round: number) => void
}): BridgeAppPresence {
  let sentBeforeLeaving: readonly string[] | null = null
  const pageDocument: Document | undefined = globalThis.document
  const swapSafety = pageDocument === undefined ? null : createPageSwapSafety(pageDocument)
  return {
    acceptAppInactive: () => {
      sentBeforeLeaving = args.requestIds()
      swapSafety?.disarm()
      emitPageAppInactive()
    },
    acceptAppResumed: (round, reloading) => {
      const sent = sentBeforeLeaving
      const safe =
        sent !== null &&
        swapSafety !== null &&
        !isPageConnectorReturnWaiting() &&
        swapSafety.answer(
          sent.some(args.hasRequest) || hasPendingInactiveWork(),
          reloading ? () => args.notifySwapSafe(false, round) : null
        )
      args.notifySwapSafe(safe, round)
    },
    navigated: () => swapSafety?.navigated(),
    disarm: () => swapSafety?.disarm()
  }
}
