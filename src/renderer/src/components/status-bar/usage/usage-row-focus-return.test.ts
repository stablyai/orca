// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { beginRowDialogOperation, returnFocusAfterRowDialog } from './usage-row-focus-return'

afterEach(() => {
  document.body.replaceChildren()
})

/** An open roster with one row group (row + reset action), a dialog and an outside button. */
function mountRoster(dialogState: 'open' | 'closed') {
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  menu.setAttribute('data-state', 'open')
  menu.tabIndex = -1
  const group = document.createElement('div')
  group.setAttribute('data-usage-row-group', 'codex')
  const row = document.createElement('div')
  row.setAttribute('data-usage-row-item', '')
  row.tabIndex = -1
  const reset = document.createElement('div')
  reset.setAttribute('data-usage-row-action', 'reset')
  reset.tabIndex = -1
  group.append(row, reset)
  menu.append(group)
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('data-state', dialogState)
  const cancel = document.createElement('button')
  dialog.append(cancel)
  const outside = document.createElement('button')
  document.body.append(menu, dialog, outside)
  return { group, reset, dialog, cancel, outside }
}

it('binds a dialog that is already mounted, as on a reopen during its exit animation', () => {
  const { group, reset, dialog, cancel } = mountRoster('open')
  const op = beginRowDialogOperation(group, dialog)!
  expect(op.content).toBe(dialog)
  // Focus moving inside the open dialog is the trap at work, not a takeover.
  cancel.focus()
  expect(op.revoked).toBe(false)
  returnFocusAfterRowDialog(op, dialog)
  expect(document.activeElement).toBe(reset)
})

it('revokes on a takeover while the closed dialog is still animating out', () => {
  const { group, dialog, outside } = mountRoster('closed')
  const op = beginRowDialogOperation(group, dialog)!
  outside.focus()
  expect(op.revoked).toBe(true)
  // The taker then disappears and focus falls to body: the old return stays revoked.
  outside.remove()
  returnFocusAfterRowDialog(op, dialog)
  expect(document.activeElement).toBe(document.body)
})
