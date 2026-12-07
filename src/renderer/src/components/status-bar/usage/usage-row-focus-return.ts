/**
 * Focus return for roster rows and their sibling action items.
 *
 * A row group owns where focus goes when one of its action items disappears, when the whole row
 * disappears, or when a dialog opened from the row closes. It only acts while it still owns focus
 * and its roster menu is logically open; otherwise the menu's own close handoff stays in charge.
 */

export const USAGE_ROW_GROUP_ATTR = 'data-usage-row-group'
export const USAGE_ROW_ITEM_ATTR = 'data-usage-row-item'
export const USAGE_ROW_ACTION_ATTR = 'data-usage-row-action'

export type UsageRowActionKey = 'refresh' | 'reset'

/** The roster menu this element belongs to, while the menu is open and not animating out. */
export function openRosterMenu(element: Element | null): HTMLElement | null {
  const menu = element?.closest<HTMLElement>('[role="menu"]') ?? null
  // Why data-state: a closing menu stays mounted for its exit animation (see keepFocusWhileMenuCloses).
  return menu && menu.isConnected && menu.getAttribute('data-state') === 'open' ? menu : null
}

function isMenuLogicallyOpen(menu: HTMLElement): boolean {
  return menu.isConnected && menu.getAttribute('data-state') === 'open'
}

function focusWithoutScroll(target: HTMLElement): void {
  target.focus({ preventScroll: true })
}

function rowItemOf(group: HTMLElement): HTMLElement | null {
  return group.querySelector<HTMLElement>(`[${USAGE_ROW_ITEM_ATTR}]`)
}

function actionOf(group: HTMLElement, key: UsageRowActionKey): HTMLElement | null {
  return group.querySelector<HTMLElement>(`[${USAGE_ROW_ACTION_ATTR}="${key}"]`)
}

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'

/**
 * Focus the open roster once `group` is leaving it. With the keyboard in use, the menu's entry focus
 * forwards to its current item, which can still be one of the departing group's; then take the
 * nearest item after the group instead (else the last one before it).
 */
function focusMenuAwayFrom(menu: HTMLElement, group: HTMLElement): void {
  focusWithoutScroll(menu)
  const active = menu.ownerDocument.activeElement
  if (!active || !group.contains(active)) {
    return
  }
  const items = Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
    (item) => !group.contains(item) && !item.hasAttribute('data-disabled')
  )
  const after = items.find(
    (item) => (group.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  )
  const target = after ?? items.at(-1)
  if (target) {
    focusWithoutScroll(target)
  }
}

/**
 * Called from an action item's layout cleanup, while its node is still attached. Acts only when
 * that node owned focus and its menu is open, so a background update never moves focus.
 */
export function returnFocusFromRemovedAction(node: HTMLElement): void {
  const active = node.ownerDocument.activeElement
  if (active !== node) {
    return
  }
  const menu = openRosterMenu(node)
  const group = node.closest<HTMLElement>(`[${USAGE_ROW_GROUP_ATTR}]`)
  if (!menu || !group) {
    return
  }
  const row = rowItemOf(group)
  focusWithoutScroll(row ?? menu)
}

/**
 * Called from a row group's layout cleanup (parents clean up before children). Acts only when
 * focus is inside the group, so a row removed while its dialog holds focus waits for the dialog.
 */
export function returnFocusFromRemovedGroup(group: HTMLElement): void {
  const active = group.ownerDocument.activeElement
  if (!active || active === group.ownerDocument.body || !group.contains(active)) {
    return
  }
  const menu = openRosterMenu(group)
  if (menu) {
    focusMenuAwayFrom(menu, group)
  }
}

/** One dialog opening from one row: identity, the roster opening it belongs to, its content. */
export type RowDialogOperation = {
  readonly group: HTMLElement
  readonly menu: HTMLElement
  readonly rosterOpening: symbol
  readonly ownsRosterOpening: () => boolean
  readonly content: HTMLElement | null
  readonly bindContent: (content: HTMLElement) => void
  revoked: boolean
  settled: boolean
  readonly dispose: () => void
}

/**
 * Start tracking a dialog opened from `group`. Returns null when the roster is not open. `content`
 * is the dialog's element when it is already mounted (reopened during its exit animation).
 */
export function beginRowDialogOperation(
  group: HTMLElement | null,
  content: HTMLElement | null = null
): RowDialogOperation | null {
  const menu = openRosterMenu(group)
  if (!group || !menu) {
    return null
  }
  const doc = group.ownerDocument
  let dialogContent = content?.isConnected ? content : null
  const rosterOpening = Symbol('usage-roster-opening')
  let currentRosterOpening: symbol | null = rosterOpening
  const invalidateClosedOpening = (records: MutationRecord[]): void => {
    if (!isMenuLogicallyOpen(menu) || records.some((record) => record.oldValue !== 'open')) {
      currentRosterOpening = null
      op.revoked = true
      op.dispose()
    }
  }
  // Keep the close transition even when the same menu reopens before the observer runs.
  const observer = new MutationObserver(invalidateClosedOpening)
  observer.observe(menu, {
    attributes: true,
    attributeFilter: ['data-state'],
    attributeOldValue: true
  })
  const onFocusIn = (event: FocusEvent): void => {
    const target = event.target
    if (!(target instanceof Node)) {
      return
    }
    // Why: while the dialog is open its trap owns focus (and pulls strays back); once it closes,
    // even mid exit animation, focus landing anywhere but the dialog or this row is a takeover.
    const dialog = op.content
    const trapActive = dialog?.isConnected === true && dialog.getAttribute('data-state') === 'open'
    if (trapActive || dialog?.contains(target) || group.contains(target)) {
      return
    }
    op.revoked = true
    op.dispose()
  }
  const op: RowDialogOperation = {
    group,
    menu,
    rosterOpening,
    ownsRosterOpening: () => {
      invalidateClosedOpening(observer.takeRecords())
      return currentRosterOpening === rosterOpening
    },
    get content() {
      return dialogContent
    },
    bindContent: (content) => {
      if (dialogContent === null) {
        dialogContent = content
      }
    },
    revoked: false,
    settled: false,
    dispose: () => {
      observer.disconnect()
      doc.removeEventListener('focusin', onFocusIn, true)
    }
  }
  doc.addEventListener('focusin', onFocusIn, true)
  return op
}

/**
 * The dialog's close auto-focus, run by its focus scope after the trap releases. Returns focus to
 * the row's reset action, else the row, else the open roster; yields when ownership is unproven.
 */
export function returnFocusAfterRowDialog(
  op: RowDialogOperation,
  closingContent: EventTarget | null
): void {
  // Why: only the content this operation opened carries its authority; an older dialog's late
  // unmount event must not settle or steer a newer operation.
  if (op.content === null || closingContent !== op.content) {
    return
  }
  const ownsRosterOpening = op.ownsRosterOpening()
  op.dispose()
  if (op.settled || op.revoked || !ownsRosterOpening) {
    op.settled = true
    return
  }
  op.settled = true
  if (!isMenuLogicallyOpen(op.menu)) {
    return
  }
  const doc = op.group.ownerDocument
  const active = doc.activeElement
  const ownsFocus =
    active === null ||
    active === doc.body ||
    op.content.contains(active) ||
    op.group.contains(active)
  if (!ownsFocus) {
    return
  }
  if (op.group.isConnected) {
    const target = actionOf(op.group, 'reset') ?? rowItemOf(op.group)
    if (target) {
      focusWithoutScroll(target)
    }
    return
  }
  // Why the roster, not a same-provider replacement: a shared provider key proves no ownership.
  // Focus fell to body with this operation's own teardown, so it may only restore the roster.
  focusMenuAwayFrom(op.menu, op.group)
}
