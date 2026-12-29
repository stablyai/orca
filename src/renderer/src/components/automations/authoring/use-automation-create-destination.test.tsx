// @vitest-environment happy-dom
import { cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAutomationHostCatalog } from '../hosts/automation-host-catalog'
import { AutomationDestinationField } from './AutomationDestinationField'
import { useAutomationCreateDestination } from './use-automation-create-destination'

afterEach(() => {
  cleanup()
})

function setup(hostLabel: string, authorityLabel: string) {
  const catalog = buildAutomationHostCatalog({
    desktop: {
      label: authorityLabel,
      ssh: {
        targetsHydrated: true,
        targets: [{ targetId: 'build', label: hostLabel, generation: 1 }],
        removedTargetLabels: new Map(),
        connectionStatusByTargetId: new Map()
      }
    },
    runtimes: [],
    runtimeCatalogSettled: true
  })
  const host = catalog.entries.find((entry) => entry.kind === 'ssh')!
  const { result } = renderHook(() =>
    useAutomationCreateDestination({
      open: true,
      catalog,
      entries: catalog.entries,
      filterStableKey: host.stableKey,
      activeWorkspaceStableKey: null,
      repoTables: new Map(),
      projects: []
    })
  )
  return result
}

describe('automation create destination host label replacement', () => {
  it('keeps dollar patterns literal in project mismatch, empty projects, and stored-on notices', () => {
    const hostLabel = "Build $$ and $& and $` and $'"
    const authorityLabel = "Server $$ and $& and $` and $'"
    const result = setup(hostLabel, authorityLabel)

    const checked = result.current.check('missing-project')
    expect(checked.ok).toBe(false)
    if (!checked.ok) {
      expect(checked.notice.message).toBe(
        `That project is not on ${hostLabel}. Choose a project on that host, or another host.`
      )
    }

    const emptyView = render(<AutomationDestinationField control={result.current.control} />)
    expect(emptyView.getByTestId('automation-create-no-projects').textContent).toBe(
      `No projects are set up on ${hostLabel}. Add one there, or choose another host.`
    )
    emptyView.unmount()

    const storedView = render(
      <AutomationDestinationField control={result.current.control} hasBots />
    )
    expect(storedView.container.textContent).toContain(
      `Stored and scheduled by ${authorityLabel}.`
    )
  })
})
