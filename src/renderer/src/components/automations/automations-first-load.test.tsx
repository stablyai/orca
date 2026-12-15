// @vitest-environment happy-dom
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Automation } from '../../../../shared/automations/automation-definition'
import { AUTOMATIONS_CHANGED_EVENT } from './events/automations-changed-window-event'
import { ExternalAutomationUncheckedHostsLine } from './external/ExternalAutomationUncheckedHostsLine'
import type {
  ExternalAutomationUncheckedHost,
  ExternalAutomationUncheckedSummary
} from './external/external-automation-unchecked-hosts'
import { isAutomationsFirstLoadPending } from './automations-first-load'
import type * as HostClientModule from './hosts/automation-host-client'
import { listAutomationsForTarget } from './hosts/automation-host-client'
import type { AutomationsPageDestinationState } from './authoring/use-automations-page-destination-state'
import type { AutomationsPageListState } from './listing/use-automations-page-list-state'
import { useAutomationsPageLocalState } from './use-automations-page-local-state'
import { useAutomationsPageRefresh } from './use-automations-page-refresh'
import type { AutomationsPageStoreState } from './use-automations-page-store-state'

vi.mock('./hosts/automation-host-client', async (importOriginal) => ({
  ...(await importOriginal<typeof HostClientModule>()),
  listAutomationsForTarget: vi.fn()
}))
// Run history is out of scope here; it would otherwise reach for window.api on mount.
vi.mock('./runs/use-selected-automation-run-history', () => ({
  useSelectedAutomationRunHistory: () => undefined
}))
// The real dialog is lazy and store-backed; only whether it stays mounted matters here.
vi.mock('../sidebar/host-lifecycle/HostRemoveDialog', () => ({
  HostRemoveDialog: ({ open, label }: { open: boolean; label: string }) =>
    open ? <div role="dialog" aria-label={`Remove ${label}`} /> : null
}))

const listMock = vi.mocked(listAutomationsForTarget)
type Listing = { resolve: (rows: Automation[]) => void; reject: (error: Error) => void }
let listings: Listing[] = []

// Every listing stays in flight until the test settles it, so assertions can run mid-refresh.
beforeEach(() => {
  listings = []
  listMock.mockImplementation(
    () =>
      new Promise<Automation[]>((resolve, reject) => {
        listings.push({ resolve, reject })
      })
  )
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

// Stable references: refresh() is memoized on them, and a new one per render would refire the mount refresh.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial stub of only the fields the page's local state and refresh hook read.
const store = {
  fetchAllWorktrees: async () => undefined,
  startupWorktreeRefreshCompleted: false,
  pendingAutomationRunNavigation: null,
  runtimeEnvironments: [],
  selectedId: null,
  defaultAgent: 'claude',
  setSelectedId: () => undefined
} as unknown as AutomationsPageStoreState
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial stub of only the fields the page's local state and refresh hook read.
const list = {
  scopedExternal: { reload: async () => undefined },
  selectedRow: null
} as unknown as AutomationsPageListState
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial stub of only the fields the page's local state and refresh hook read.
const destination = {
  automationHostTargetFor: () => null,
  automationDispatchContext: null,
  getDefaultTarget: () => null
} as unknown as AutomationsPageDestinationState

const devbox: ExternalAutomationUncheckedHost = {
  key: 'ssh:devbox',
  label: 'devbox',
  reasons: ['ssh: connect to host devbox port 22: Connection refused'],
  entry: null,
  removal: { hostId: 'ssh:devbox', target: { kind: 'ssh', targetId: 'devbox' } }
}
const removable: ExternalAutomationUncheckedSummary = {
  text: "Couldn't check devbox",
  hosts: [devbox]
}
const unremovable: ExternalAutomationUncheckedSummary = {
  ...removable,
  hosts: [{ ...devbox, removal: null }]
}

// The list panel in miniature: the page's own local state, refresh and first-load gate around the real line.
function Harness({
  summary
}: {
  summary: ExternalAutomationUncheckedSummary | null
}): React.JSX.Element {
  const local = useAutomationsPageLocalState(store)
  const pageRefresh = useAutomationsPageRefresh({ store, local, list, destination })
  const toolbarRef = useRef<HTMLDivElement>(null)
  const loadingList = isAutomationsFirstLoadPending({
    isLoading: local.isLoading,
    hasListItems: local.automations.length > 0,
    hasCompletedInitialLoad: local.hasCompletedInitialLoad
  })
  if (loadingList) {
    return <div data-testid="skeleton" />
  }
  return (
    <>
      <div ref={toolbarRef}>
        <button type="button">Filters</button>
      </div>
      <ExternalAutomationUncheckedHostsLine
        summary={summary}
        focusFallbackRef={toolbarRef}
        onRetry={() => void pageRefresh.refresh()}
      />
    </>
  )
}

const line = (): Element | null => document.querySelector('[data-external-managers="unchecked"]')
const actions = (): HTMLElement => screen.getByRole('button', { name: 'Host actions' })

async function settleLatest(outcome: 'fail' | 'empty'): Promise<void> {
  const listing = listings.at(-1)!
  await act(async () => {
    if (outcome === 'fail') {
      listing.reject(new Error('listing failed'))
    } else {
      listing.resolve([])
    }
  })
}

function expectPanelKept(): void {
  expect(screen.queryByTestId('skeleton')).toBeNull()
  expect(line()).not.toBeNull()
}

it('shows the skeleton only for a failed first load and keeps the line, dialog and focus through later refreshes', async () => {
  const view = render(<Harness summary={removable} />)
  expect(screen.getByTestId('skeleton')).toBeTruthy()
  expect(line()).toBeNull()

  await settleLatest('fail')
  await waitFor(() => expectPanelKept())

  // Retry, window focus and an automations-changed event each refresh while the panel stays put.
  const triggers: (() => void)[] = [
    () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })),
    () => window.dispatchEvent(new Event('focus')),
    () => window.dispatchEvent(new CustomEvent(AUTOMATIONS_CHANGED_EVENT, { detail: {} }))
  ]
  for (const trigger of triggers) {
    actions().focus()
    const before = listings.length
    act(trigger)
    expect(listings.length).toBeGreaterThan(before)
    expectPanelKept()
    expect(document.activeElement).toBe(actions())
    await settleLatest('fail')
    expectPanelKept()
  }

  // An open Remove dialog survives a refresh.
  actions().focus()
  fireEvent.keyDown(actions(), { key: 'Enter' })
  fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Remove host…' }), { key: 'Enter' })
  expect(await screen.findByRole('dialog', { name: 'Remove devbox' })).toBeTruthy()
  act(() => window.dispatchEvent(new Event('focus')))
  expectPanelKept()
  expect(screen.getByRole('dialog', { name: 'Remove devbox' })).toBeTruthy()
  await settleLatest('fail')
  expect(screen.getByRole('dialog', { name: 'Remove devbox' })).toBeTruthy()

  // The host stops being removable mid-refresh: ⋯ goes, the dialog closes, focus lands on Retry.
  actions().focus()
  act(() => window.dispatchEvent(new Event('focus')))
  view.rerender(<Harness summary={unremovable} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Host actions' })).toBeNull()
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry' }))
  )
  await settleLatest('fail')

  // The host clears mid-refresh: the line goes and focus lands on the list's Filters.
  act(() => window.dispatchEvent(new Event('focus')))
  view.rerender(<Harness summary={null} />)
  expect(line()).toBeNull()
  expect(screen.queryByTestId('skeleton')).toBeNull()
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters' }))
  )
  await settleLatest('empty')
  expect(screen.queryByTestId('skeleton')).toBeNull()
})
