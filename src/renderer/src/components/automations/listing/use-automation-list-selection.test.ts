// @vitest-environment happy-dom
// Pausing or deleting several automations: one that is hidden, gone, renamed or locked while the menu or question is open stays untouched.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import type { AutomationListRow } from './automation-list-row-identity'
import { buildAutomationListViewItems } from './automation-list-view'
import { useAutomationListSelection } from './use-automation-list-selection'

afterEach(cleanup)

const row = (id: string, name: string) =>
  makeAutomationListRow({ hostStableKey: 'desktop', automation: makeAutomation({ id, name }) })
const mac = navigator.userAgent.includes('Mac')
const cmdOrCtrl = { metaKey: mac, ctrlKey: !mac, shiftKey: false }
type Props = { rows: AutomationListRow[]; locked?: string }
const names = (rows: readonly AutomationListRow[] | null) => rows?.map((r) => r.automation.name)

it('offers and deletes only what is still listed, still named so and still allowed', () => {
  const [backups, audit, triage, notes] = [
    row('1', 'Backups'),
    row('2', 'Audit'),
    row('3', 'Triage'),
    row('4', 'Notes')
  ]
  const initialProps: Props = { rows: [backups, audit, triage, notes] }
  const listRef = { current: null }
  const { result, rerender } = renderHook(
    ({ rows, locked }: Props) =>
      useAutomationListSelection(
        buildAutomationListViewItems({ rows, externalEntries: [] }),
        listRef,
        (r) => r.key !== locked
      ),
    { initialProps }
  )
  for (const chosen of [backups, audit, triage, notes]) {
    act(() => void result.current.updateSelectionForGesture(cmdOrCtrl, chosen))
  }
  act(() => result.current.openMenu(backups))
  act(() => result.current.clearSelection())
  rerender({ rows: [backups, audit, triage] })
  const asked = result.current.menuRowsFor(backups)
  expect(names(asked)).toEqual(['Backups', 'Audit', 'Triage'])

  const { stillOffered } = result.current
  rerender({ rows: [backups, row('2', 'Audit v2'), triage, notes], locked: triage.key })
  expect(names(stillOffered(asked ?? [], 'delete'))).toEqual(['Backups'])

  act(() => result.current.onMenuOpenChange(backups, false))
  act(() => result.current.onMenuOpenChange(backups, true))
  expect(result.current.menuRowsFor(backups)).toBeNull()
})
