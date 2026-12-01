import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { focusElement, usable } from './row-focus-keeper'
import type { AutomationEnabledOverride } from './bot-automation-row-membership'
import type {
  BotAutomationDeleteAdmission,
  BotAutomationDeleteIntent,
  BotAutomationDeleteOutcome,
  BotAutomationDeletion
} from './use-bot-automation-delete'

export type BotAutomationFocusIntent = BotAutomationDeleteIntent & {
  rowKey: string
  saved: AutomationEnabledOverride | null
}

type FollowedDelete = {
  intent: BotAutomationFocusIntent
  mount: HTMLElement
  opId: number
  order: string[]
  awaitingClose: boolean
  restoreRow: boolean
  leftOtherwise: boolean
  foldedPending: boolean
  outcome: BotAutomationDeleteOutcome | null
  /** Focus went somewhere other than the row, its menu or its confirm since the delete was admitted
   *  (Tab, a press, a screen reader, code): the handoff is no longer the user's. */
  yielded: boolean
}

/** Each row's first usable control, by key: a wait's name takes focus as an automation's does. */
function focusableRows(section: HTMLElement | null): Map<string, HTMLElement> {
  const rows = new Map<string, HTMLElement>()
  for (const row of section?.querySelectorAll<HTMLElement>('[data-bot-panel-row]') ?? []) {
    const key = row.dataset.botPanelRow
    const button = [...row.querySelectorAll<HTMLElement>('button')].find((each) => usable(each))
    if (key && button && !rows.has(key)) {
      rows.set(key, button)
    }
  }
  return rows
}

const focus = focusElement

/** Where focus may go while a delete is pending without the user having left it: the deleted row, the
 *  menu or confirm dialog it came from, or the page. */
function withinDelete(entry: FollowedDelete, target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return true
  }
  const row = target.closest<HTMLElement>('[data-bot-panel-row]')
  return (
    row?.dataset.botPanelRow === entry.intent.rowKey ||
    Boolean(target.closest('[role="menu"], [role="alertdialog"], [role="dialog"]'))
  )
}

function canMoveFocus(entry: FollowedDelete, button?: HTMLElement): boolean {
  const active = entry.mount.ownerDocument.activeElement
  return (
    !active ||
    active === entry.mount.ownerDocument.body ||
    Boolean(button?.closest('[data-bot-panel-row]')?.contains(active))
  )
}

function ownsFocus(
  entry: FollowedDelete,
  mount: HTMLElement | null,
  view: BotAutomationDeletion
): boolean {
  const pending = view.pending.get(entry.intent.id)
  return (
    mount === entry.mount &&
    view.ownsFocus(entry.intent) &&
    (!pending || pending.opId === entry.opId)
  )
}

export function useBotAutomationDeleteFocus({
  deletion,
  open,
  panelFallback,
  troubleCleared
}: {
  deletion: BotAutomationDeletion
  open: boolean
  panelFallback: RefObject<HTMLDivElement | null>
  troubleCleared: (intent: BotAutomationFocusIntent) => boolean
}) {
  const section = useRef<HTMLElement | null>(null)
  const newButton = useRef<HTMLButtonElement | null>(null)
  const [newShown, setNewShown] = useState(false)
  const revealing = useRef<FollowedDelete | null>(null)
  const followed = useRef(new Map<number, FollowedDelete>())
  const closing = useRef(new Map<number, FollowedDelete>())
  const liveDeletion = useRef(deletion)
  const [revision, wake] = useState(0)
  // While a delete is followed, focus or a press landing outside it hands the user's place back to them.
  const stopWatching = useRef<(() => void) | null>(null)
  const watchFocus = (doc: Document): void => {
    if (stopWatching.current) {
      return
    }
    const onMove = (event: Event): void => {
      for (const entry of followed.current.values()) {
        if (!entry.awaitingClose && !withinDelete(entry, event.target)) {
          entry.yielded = true
        }
      }
    }
    doc.addEventListener('focusin', onMove, true)
    doc.addEventListener('pointerdown', onMove, true)
    stopWatching.current = () => {
      doc.removeEventListener('focusin', onMove, true)
      doc.removeEventListener('pointerdown', onMove, true)
      stopWatching.current = null
    }
  }
  useEffect(() => () => stopWatching.current?.(), [])

  const follow = (
    intent: BotAutomationFocusIntent,
    admission: BotAutomationDeleteAdmission,
    dialog?: number
  ): void => {
    if (!section.current) {
      return
    }
    const entry: FollowedDelete = {
      intent,
      mount: section.current,
      opId: admission.opId,
      order: [...focusableRows(section.current).keys()],
      awaitingClose: dialog !== undefined,
      restoreRow: false,
      leftOtherwise: false,
      foldedPending: false,
      outcome: null,
      yielded: false
    }
    for (const [id, previous] of followed.current) {
      if (previous.intent.rowKey === intent.rowKey) {
        followed.current.delete(id)
      }
    }
    if (revealing.current?.intent.rowKey === intent.rowKey) {
      revealing.current = null
      setNewShown(false)
    }
    followed.current.set(entry.opId, entry)
    watchFocus(entry.mount.ownerDocument)
    if (dialog !== undefined) {
      closing.current.set(dialog, entry)
    }
    void admission.settled.then((outcome) => {
      if (
        followed.current.get(entry.opId) === entry &&
        ownsFocus(entry, section.current, liveDeletion.current)
      ) {
        entry.outcome = outcome
        wake((value) => value + 1)
      }
    })
  }

  const onCloseAutoFocus = (dialog: number, event: Event): void => {
    const entry = closing.current.get(dialog)
    closing.current.delete(dialog)
    if (entry) {
      event.preventDefault()
      if (
        followed.current.get(entry.opId) === entry &&
        ownsFocus(entry, section.current, liveDeletion.current)
      ) {
        entry.awaitingClose = false
        entry.restoreRow = true
        wake((value) => value + 1)
      }
    }
  }

  useLayoutEffect(() => {
    liveDeletion.current = deletion
    if (!revealing.current && followed.current.size === 0) {
      stopWatching.current?.()
      return
    }
    const rows = focusableRows(section.current)
    const foldButton = section.current?.querySelector<HTMLElement>('button[aria-expanded]')
    const tryFocus = (entry: FollowedDelete, target?: HTMLElement | null): boolean =>
      ownsFocus(entry, section.current, deletion) &&
      canMoveFocus(entry, rows.get(entry.intent.rowKey)) &&
      focus(target)
    const fallback = (entry: FollowedDelete): void => {
      if (!tryFocus(entry, foldButton)) {
        tryFocus(entry, panelFallback.current)
      }
    }
    const mayHandOff = (entry: FollowedDelete): boolean => {
      const { intent } = entry
      const membership = deletion.membership(intent)
      return (
        ownsFocus(entry, section.current, deletion) &&
        !entry.leftOtherwise &&
        !rows.has(intent.rowKey) &&
        !entry.yielded &&
        canMoveFocus(entry) &&
        ((entry.outcome === 'hidden' &&
          (deletion.hidden.has(intent.id) || membership === 'absent')) ||
          (entry.outcome === 'omitted' && membership === 'absent') ||
          (entry.outcome === 'trouble-cleared' &&
            membership === 'listed' &&
            entry.foldedPending &&
            intent.admittedAsTrouble &&
            !open &&
            troubleCleared(intent)))
      )
    }
    const reveal = revealing.current
    if (reveal && newShown) {
      revealing.current = null
      // Folded or offline since it asked, New is no place for focus: the fold header or panel is.
      if (!open || deletion.offline) {
        if (mayHandOff(reveal)) {
          fallback(reveal)
        }
      } else if (mayHandOff(reveal)) {
        if (!tryFocus(reveal, newButton.current)) {
          fallback(reveal)
        }
      }
      if (document.activeElement !== newButton.current) {
        setNewShown(false)
      }
    }
    for (const [opId, entry] of followed.current) {
      if (!ownsFocus(entry, section.current, deletion)) {
        followed.current.delete(opId)
        continue
      }
      const button = rows.get(entry.intent.rowKey)
      const stillPending = deletion.pending.get(entry.intent.id)?.opId === opId
      if (open || stillPending) {
        entry.foldedPending = !open && Boolean(button)
      }
      if (button) {
        entry.order = [...rows.keys()]
        if (stillPending) {
          entry.leftOtherwise = false
        }
      } else if (
        stillPending &&
        deletion.membership(entry.intent) === 'listed' &&
        !deletion.hidden.has(entry.intent.id)
      ) {
        entry.leftOtherwise = true
      }
      if (entry.awaitingClose) {
        continue
      }
      if (entry.restoreRow) {
        entry.restoreRow = false
        if (button && !tryFocus(entry, button)) {
          tryFocus(entry, panelFallback.current)
        }
      }
      if (!entry.outcome) {
        continue
      }
      followed.current.delete(opId)
      if (!mayHandOff(entry)) {
        continue
      }
      const at = entry.order.indexOf(entry.intent.rowKey)
      const before = at === -1 ? 0 : entry.order.slice(0, at).filter((key) => rows.has(key)).length
      const buttons = [...rows.values()]
      if (tryFocus(entry, buttons[before]) || tryFocus(entry, buttons[before - 1])) {
        continue
      }
      if (open && !deletion.offline) {
        revealing.current = entry
        setNewShown(true)
      } else {
        fallback(entry)
      }
    }
    if (followed.current.size === 0) {
      stopWatching.current?.()
    }
  }, [deletion, newShown, open, panelFallback, revision, troubleCleared])

  return { section, newButton, newShown, setNewShown, follow, onCloseAutoFocus }
}
