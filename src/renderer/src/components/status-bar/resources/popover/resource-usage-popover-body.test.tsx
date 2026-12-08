// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '../../../../../../shared/diagnostics/process-stats-types'
import type { Translate } from '@/i18n/use-translate'
import type { RuntimeHostResourceSample } from '../workspace-attribution/resource-usage-merge-types'
import { getResourceMemoryMetricCopy } from './resource-memory-metric-copy'
import { renderResourceUsagePopoverBody } from './resource-usage-popover-body'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'

afterEach(cleanup)

const testTranslate: Translate = (key, defaultValue, options) => {
  const count = options?.count
  const template =
    count === 1 && typeof options?.defaultValue_one === 'string'
      ? options.defaultValue_one
      : (defaultValue ?? key)
  return count === undefined ? template : template.replace('{{count}}', String(count))
}

function makeSnapshot(unattributedTerminalCount?: number): MemorySnapshot {
  return {
    app: {
      cpu: 1,
      memory: 100 * 1024 ** 2,
      main: { cpu: 1, memory: 100 * 1024 ** 2 },
      renderer: { cpu: 0, memory: 0 },
      other: { cpu: 0, memory: 0 },
      history: []
    },
    worktrees: [],
    ...(unattributedTerminalCount === undefined ? {} : { unattributedTerminalCount }),
    host: {
      totalMemory: 16 * 1024 ** 3,
      freeMemory: 4 * 1024 ** 3,
      availableMemory: 8 * 1024 ** 3,
      availableMemorySource: 'free-memory',
      usedMemory: 8 * 1024 ** 3,
      memoryUsagePercent: 50,
      cpuCoreCount: 8,
      loadAverage1m: 1
    },
    processMemoryMetric: 'footprint',
    totalCpu: 1,
    totalMemory: 100 * 1024 ** 2,
    collectedAt: 1
  }
}

function renderBody(options: {
  resourceSnapshot: MemorySnapshot | null
  memoryUnavailable: boolean
  runtimeHostResources?: readonly RuntimeHostResourceSample[]
}) {
  return render(
    renderResourceUsagePopoverBody(
      {
        setPopoverBodyNode: vi.fn(),
        hostGroup: { hostId: LOCAL_EXECUTION_HOST_ID, label: 'This computer', repos: [] },
        teammateRows: null,
        resourceSnapshot: options.resourceSnapshot,
        memoryUnavailable: options.memoryUnavailable,
        sortOption: 'memory',
        setSortOption: vi.fn(),
        memoryMetricCopy: getResourceMemoryMetricCopy('footprint', testTranslate),
        collapsedRepos: new Set(),
        toggleRepo: vi.fn(),
        collapsedWorktrees: new Set(),
        activeWorktreeId: null,
        toggleWorktree: vi.fn(),
        navigateToWorktree: vi.fn(),
        navigateToTab: vi.fn(),
        openChat: vi.fn(),
        sharedAgentUsage: null,
        deleteWorktree: vi.fn(),
        handleKillSession: vi.fn(),
        daemonUnreachable: false,
        runtimeHostResources: options.runtimeHostResources
      },
      testTranslate
    )
  )
}

it('hides the unmeasured-terminals note when unattributedTerminalCount is 0 or absent', () => {
  renderBody({ resourceSnapshot: makeSnapshot(0), memoryUnavailable: false })
  expect(screen.queryByText(/not measured/i)).toBeNull()

  cleanup()
  renderBody({ resourceSnapshot: makeSnapshot(undefined), memoryUnavailable: false })
  expect(screen.queryByText(/not measured/i)).toBeNull()
})

it('renders singular and plural unmeasured-terminals notes when unattributedTerminalCount > 0', () => {
  renderBody({ resourceSnapshot: makeSnapshot(1), memoryUnavailable: false })
  expect(screen.getByText('1 terminal not measured')).toBeTruthy()

  cleanup()
  renderBody({ resourceSnapshot: makeSnapshot(3), memoryUnavailable: false })
  expect(screen.getByText('3 terminals not measured')).toBeTruthy()
})

it('shows Memory unavailable without a Retry button when unavailable, and Loading… while loading, aligned without an empty icon lead spacer', () => {
  renderBody({ resourceSnapshot: null, memoryUnavailable: false })
  const loadingStatus = screen.getByRole('status')
  expect(loadingStatus.textContent).toBe('Loading…')
  expect(loadingStatus.querySelector('span.size-3')).toBeNull()

  cleanup()
  renderBody({ resourceSnapshot: null, memoryUnavailable: true })
  const unavailableStatus = screen.getByRole('status')
  expect(unavailableStatus.textContent).toBe('Memory unavailable')
  expect(unavailableStatus.querySelector('span.size-3')).toBeNull()
  expect(screen.queryByRole('button', { name: /retry/i })).toBeNull()
})

it('renders the unmeasured-terminals note outside the scrollable list container with bounded height and paired-host truncation', () => {
  const longHostLabel = 'prod-build-worker-us-west-2-arm64-cluster-node-042'
  const { container } = renderBody({
    resourceSnapshot: makeSnapshot(3),
    memoryUnavailable: false,
    runtimeHostResources: [
      {
        hostId: 'runtime:env-build',
        hostLabel: longHostLabel,
        worktrees: [],
        unattributedTerminalCount: 2
      }
    ]
  })
  const scrollList = container.querySelector('.overflow-y-auto')
  const localNote = screen.getByText('3 terminals not measured')
  const hostLabelEl = screen.getByText(longHostLabel)
  const countEl = screen.getByText('· 2 terminals not measured')
  const pairedRow = hostLabelEl.parentElement
  const notesContainer = localNote.parentElement

  expect(scrollList).not.toBeNull()
  expect(scrollList?.contains(localNote)).toBe(false)
  expect(scrollList?.contains(hostLabelEl)).toBe(false)

  expect(notesContainer?.getAttribute('role')).toBe('region')
  expect(notesContainer?.getAttribute('aria-label')).toBe('Unmeasured terminals')
  expect(notesContainer?.getAttribute('tabindex')).toBeNull()
  expect(notesContainer?.className).toContain('shrink-0')
  expect(notesContainer?.className).toContain('px-3')
  expect(notesContainer?.className).toMatch(/\bmax-h-\S+/)
  expect(notesContainer?.className).toContain('overflow-y-auto')
  expect(notesContainer?.className).toContain('focus-visible:outline-none')
  expect(notesContainer?.className).toContain('focus-visible:ring-2')
  expect(notesContainer?.className).toContain('focus-visible:ring-inset')
  expect(notesContainer?.className).toContain('focus-visible:ring-ring')
  expect(localNote.className).toContain('shrink-0')

  expect(pairedRow?.className).toContain('flex')
  expect(pairedRow?.className).toContain('min-w-0')
  expect(pairedRow?.className).toContain('shrink-0')
  expect(hostLabelEl.className).toContain('truncate')
  expect(hostLabelEl.getAttribute('title')).toBe(longHostLabel)
  expect(countEl.className).toContain('shrink-0')
  expect(countEl.className).toContain('whitespace-nowrap')

  cleanup()
  renderBody({
    resourceSnapshot: makeSnapshot(1),
    memoryUnavailable: false,
    runtimeHostResources: [
      { hostId: 'runtime:env-1', hostLabel: 'host-1', worktrees: [], unattributedTerminalCount: 2 },
      { hostId: 'runtime:env-2', hostLabel: 'host-2', worktrees: [], unattributedTerminalCount: 3 },
      { hostId: 'runtime:env-3', hostLabel: 'host-3', worktrees: [], unattributedTerminalCount: 1 },
      { hostId: 'runtime:env-4', hostLabel: 'host-4', worktrees: [], unattributedTerminalCount: 4 },
      { hostId: 'runtime:env-5', hostLabel: 'host-5', worktrees: [], unattributedTerminalCount: 2 },
      { hostId: 'runtime:env-6', hostLabel: 'host-6', worktrees: [], unattributedTerminalCount: 1 }
    ]
  })
  const overflowRegion = screen.getByRole('region', { name: 'Unmeasured terminals' })
  expect(overflowRegion.getAttribute('tabindex')).toBe('0')
  expect(screen.getByText('1 terminal not measured').className).toContain('shrink-0')

  cleanup()
  renderBody({
    resourceSnapshot: makeSnapshot(0),
    memoryUnavailable: false,
    runtimeHostResources: [
      {
        hostId: 'runtime:env-build',
        hostLabel: 'build-box',
        worktrees: [],
        unattributedTerminalCount: 1
      }
    ]
  })
  expect(screen.getByText('build-box')).toBeTruthy()
  expect(screen.getByText('· 1 terminal not measured')).toBeTruthy()
  expect(screen.queryByText(/^0 /)).toBeNull()
})
