// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '../../../../../../shared/diagnostics/process-stats-types'
import type { Translate } from '@/i18n/use-translate'
import { getResourceMemoryMetricCopy } from './resource-memory-metric-copy'
import { renderResourceUsagePopoverBody } from './resource-usage-popover-body'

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
}) {
  return render(
    renderResourceUsagePopoverBody(
      {
        setPopoverBodyNode: vi.fn(),
        unifiedRepos: [],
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
        appCollapsed: true,
        setAppCollapsed: vi.fn(),
        daemonUnreachable: false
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
