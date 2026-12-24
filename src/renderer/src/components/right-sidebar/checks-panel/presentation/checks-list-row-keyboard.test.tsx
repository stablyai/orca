// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'

const list = vi.hoisted(() => ({ expanded: false, toggleCheckExpanded: vi.fn() }))

const check: PRCheckDetail = {
  name: 'unit-tests',
  status: 'completed',
  conclusion: 'failure',
  url: 'https://github.com/acme/app/actions/runs/1'
}
const row = { check, key: 'ctx:unit-tests:0' }

vi.mock('../refresh/use-checks-list-state', () => ({
  useChecksListState: () => ({
    resolvedWorktreeId: 'wt-1',
    checksExpanded: true,
    setChecksExpanded: vi.fn(),
    expandedCheckKeys: new Set(list.expanded ? [row.key] : []),
    detailsByCheckKey: {},
    shouldConstrainCheckList: false,
    detailsHeight: 240,
    handleResizeStart: vi.fn(),
    rows: [row],
    passingCount: 0,
    failingCount: 1,
    cancelledCount: 0,
    pendingCount: 0,
    neutralCount: 0,
    toggleCheckExpanded: list.toggleCheckExpanded,
    requestCheckDetails: vi.fn()
  })
}))
vi.mock('./check-run-details', () => ({ CheckRunDetails: () => <div>check details</div> }))
vi.mock('@/lib/browser/navigation/app-http-link-open', () => ({
  openAppHttpLink: vi.fn(),
  openAppHttpLinkFromAnchor: vi.fn()
}))

const { ChecksList } = await import('./checks-list')

beforeEach(() => {
  list.expanded = false
  list.toggleCheckExpanded.mockReset()
})
afterEach(cleanup)

function renderList(): HTMLElement {
  render(
    <TooltipProvider>
      <ChecksList checks={[check]} checksLoading={false} checkDetailsContextKey="ctx" />
    </TooltipProvider>
  )
  return screen.getByText('unit-tests').parentElement!
}

it('expands a focused check row with Enter or Space', () => {
  const checkRow = renderList()
  expect(checkRow.tabIndex).toBe(0)
  checkRow.focus()
  expect(document.activeElement).toBe(checkRow)

  fireEvent.keyDown(checkRow, { key: 'Enter' })
  fireEvent.keyDown(checkRow, { key: ' ' })

  expect(list.toggleCheckExpanded.mock.calls).toEqual([[row], [row]])
})

it("leaves the row's link button its own keys and reports the row's expanded state", () => {
  const checkRow = renderList()
  expect(checkRow.getAttribute('aria-expanded')).toBe('false')

  fireEvent.keyDown(screen.getByRole('button', { name: 'Open check details' }), { key: 'Enter' })
  expect(list.toggleCheckExpanded).not.toHaveBeenCalled()

  cleanup()
  list.expanded = true
  expect(renderList().getAttribute('aria-expanded')).toBe('true')
})
