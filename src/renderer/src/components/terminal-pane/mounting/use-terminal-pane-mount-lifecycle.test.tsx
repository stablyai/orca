// @vitest-environment happy-dom
import { Component, useEffect, useState, useSyncExternalStore } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LocalScrollbackSnapshots } from '@/runtime/hosted-terminals/hydration/host-terminal-scrollback-hydration'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'
import type { TerminalPaneLifecycleRefs } from './use-terminal-pane-lifecycle-refs'
import { useTerminalPaneMountLifecycle } from './use-terminal-pane-mount-lifecycle'

const commits: ((snapshots: LocalScrollbackSnapshots) => void)[] = []
let hydration: 'manual' | 'resolved' | 'none' = 'manual'
let mountError: Error | null = null
let storeVersion = 0
const storeListeners = new Set<() => void>()
const emitStore = (): void => {
  storeVersion++
  for (const listener of storeListeners) {
    listener()
  }
}

vi.mock('@/runtime/hosted-terminals/hydration/host-terminal-scrollback-hydration', () => ({
  startHostTerminalScrollbackHydration: (
    _tabId: string,
    _worktreeId: string,
    _deps: unknown,
    _isCurrent: unknown,
    commit: (snapshots: LocalScrollbackSnapshots) => void
  ) => {
    if (hydration === 'none') {
      return null
    }
    const retire = (): void => {}
    if (hydration === 'resolved') {
      const ready = Promise.resolve().then(() => {
        commit({})
        return {}
      })
      return { local: Promise.resolve(false), ready, retire }
    }
    commits.push(commit)
    return { local: Promise.resolve(false), ready: new Promise(() => {}), retire }
  }
}))
vi.mock('../controller/tab-state/terminal-tab-lookup', () => ({
  getCachedTerminalTabForWorktree: () => ({ id: 'tab' })
}))
vi.mock(
  '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization',
  () => ({ sanitizeTerminalLayoutPaneTitles: (layout: unknown) => layout })
)
// Stands in for the mount's own store writes and pane-count sync.
vi.mock('./terminal-pane-mount-preparation', () => ({
  prepareTerminalPaneMount: (deps: UseTerminalPaneLifecycleDeps) => {
    if (mountError) {
      throw mountError
    }
    deps.setPaneCount(1)
    emitStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only checks manager identity, never calls it
    deps.managerRef.current = {} as never
    return undefined
  }
}))

afterEach(() => {
  cleanup()
  commits.length = 0
  hydration = 'manual'
  mountError = null
  storeVersion = 0
  storeListeners.clear()
  vi.restoreAllMocks()
})

class Boundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }
  render(): React.ReactNode {
    return this.state.error ? (
      <div data-testid="boundary">{this.state.error.message}</div>
    ) : (
      this.props.children
    )
  }
}

const TAB_COUNT = 60

function Tab({ index }: { index: number }): React.JSX.Element {
  useSyncExternalStore(
    (listener) => {
      storeListeners.add(listener)
      return () => storeListeners.delete(listener)
    },
    () => storeVersion
  )
  const [paneCount, setPaneCount] = useState(0)
  const [deps] = useState(
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mount preparation is mocked; the hook reads only these fields
      ({
        tabId: `tab-${index}`,
        worktreeId: 'wt',
        cwd: undefined,
        settings: null,
        managerRef: { current: null },
        initialLayoutRef: { current: { root: null, activeLeafId: null, expandedLeafId: null } },
        setPaneCount
      }) as unknown as UseTerminalPaneLifecycleDeps
  )
  deps.setPaneCount = setPaneCount
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refs pass through to the mocked preparation untouched
  const { phase } = useTerminalPaneMountLifecycle(deps, {} as TerminalPaneLifecycleRefs)
  // Like the agent-hint seed: a passive effect keyed on pane count that sets state once panes exist.
  const [hinted, setHinted] = useState(false)
  useEffect(() => {
    if (paneCount > 0) {
      setHinted(true)
    }
  }, [paneCount])
  return <div data-testid="tab" data-phase={phase} data-panes={paneCount} data-hinted={hinted} />
}

it('does not throw React #185 when many tabs mount from staggered hydration microtasks', async () => {
  const errors: unknown[] = []
  const onError = (event: ErrorEvent): void => {
    errors.push(event.error)
    event.preventDefault()
  }
  window.addEventListener('error', onError)
  try {
    render(
      <>
        {Array.from({ length: TAB_COUNT }, (_, i) => (
          <Tab key={i} index={i} />
        ))}
      </>
    )
    await waitFor(() => expect(commits).toHaveLength(TAB_COUNT))

    // Each tab's hydration resolves in its own microtask, as after a relaunch with many restored tabs.
    for (const commit of commits.splice(0)) {
      commit({})
      await Promise.resolve()
      await Promise.resolve()
    }

    await waitFor(() => {
      const tabs = document.querySelectorAll('[data-testid="tab"]')
      expect(tabs).toHaveLength(TAB_COUNT)
      for (const tab of tabs) {
        expect(tab.getAttribute('data-phase')).toBe('ready')
        expect(tab.getAttribute('data-panes')).toBe('1')
        expect(tab.getAttribute('data-hinted')).toBe('true')
      }
    })
  } finally {
    window.removeEventListener('error', onError)
  }
  expect(errors).toEqual([])
})

it.each(['resolved', 'none'] as const)(
  'surfaces a mount throw to the error boundary (hydration: %s)',
  async (mode) => {
    hydration = mode
    mountError = new Error('mount failed')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <Boundary>
        <Tab index={0} />
      </Boundary>
    )
    await waitFor(() =>
      expect(document.querySelector('[data-testid="boundary"]')?.textContent).toBe('mount failed')
    )
  }
)
