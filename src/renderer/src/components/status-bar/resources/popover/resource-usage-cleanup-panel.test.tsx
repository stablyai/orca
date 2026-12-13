// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Translate } from '@/i18n/use-translate'
import type { MemorySnapshot } from '../../../../../../shared/diagnostics/process-stats-types'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import type { WorkspaceSpaceAnalysis } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { useAppStore } from '../../../../store/index'
import type { AppState } from '../../../../store/types'
import { ResourceUsageStatusSegment } from '../ResourceUsageStatusSegment'
import { OrphanTerminalsBanner, ResourceUsageCleanupPanel } from './resource-usage-cleanup-panel'

const testTranslate: Translate = (key, defaultValue, options) => {
  const count = options?.count
  const template =
    count === 1 && typeof options?.defaultValue_one === 'string'
      ? options.defaultValue_one
      : (defaultValue ?? key)
  return count === undefined ? template : template.replace('{{count}}', String(count))
}

function makeSnapshot(): MemorySnapshot {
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
    unattributedTerminalCount: 0,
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

const ORPHAN_SESSIONS: PtyListedSession[] = [
  {
    id: 'orphan-1',
    incarnationId: 'inc-1',
    fencedTermination: true,
    cwd: '/tmp/a',
    title: 'zsh',
    agentOwnership: 'absent'
  },
  {
    id: 'orphan-2',
    incarnationId: 'inc-2',
    fencedTermination: true,
    cwd: '/tmp/b',
    title: 'zsh',
    agentOwnership: 'absent'
  }
]

const SCANNED_SPACE: WorkspaceSpaceAnalysis = {
  scannedAt: Date.now() - 60_000,
  totalSizeBytes: 10 * 1024 ** 3,
  reclaimableBytes: 4 * 1024 ** 3,
  worktreeCount: 6,
  scannedWorktreeCount: 6,
  unavailableWorktreeCount: 0,
  repos: [],
  worktrees: []
}

let listSessionsMock: ReturnType<typeof vi.fn<() => Promise<PtyListedSession[]>>>
let killMock: ReturnType<typeof vi.fn<(id: string) => Promise<void>>>
let refreshWorkspaceSpaceSpy: ReturnType<typeof vi.fn<AppState['refreshWorkspaceSpace']>>
let cancelWorkspaceSpaceScanSpy: ReturnType<typeof vi.fn<AppState['cancelWorkspaceSpaceScan']>>
let openModalSpy: ReturnType<typeof vi.fn<AppState['openModal']>>
let openSpacePageSpy: ReturnType<typeof vi.fn<AppState['openSpacePage']>>

const initialStore = useAppStore.getState()

beforeEach(() => {
  listSessionsMock = vi.fn<() => Promise<PtyListedSession[]>>().mockResolvedValue(ORPHAN_SESSIONS)
  killMock = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined)
  refreshWorkspaceSpaceSpy = vi
    .fn<AppState['refreshWorkspaceSpace']>()
    .mockResolvedValue(SCANNED_SPACE)
  cancelWorkspaceSpaceScanSpy = vi
    .fn<AppState['cancelWorkspaceSpaceScan']>()
    .mockResolvedValue(true)
  openModalSpy = vi.fn<AppState['openModal']>()
  openSpacePageSpy = vi.fn<AppState['openSpacePage']>()

  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      memory: {
        getSnapshot: vi.fn().mockResolvedValue(makeSnapshot()),
        onResourceWindowVisibility: vi.fn(() => () => {}),
        resourceWindowVisible: vi.fn().mockResolvedValue(true)
      },
      pty: {
        listSessions: listSessionsMock,
        kill: killMock,
        onSpawned: vi.fn(() => () => {}),
        onExit: vi.fn(() => () => {})
      }
    }
  })

  useAppStore.setState({
    memorySnapshot: makeSnapshot(),
    memorySnapshotError: null,
    workspaceSessionReady: true,
    workspaceSpaceAnalysis: null,
    workspaceSpaceScanProgress: null,
    workspaceSpaceScanError: null,
    workspaceSpaceScanning: false,
    refreshWorkspaceSpace: refreshWorkspaceSpaceSpy,
    cancelWorkspaceSpaceScan: cancelWorkspaceSpaceScanSpy,
    openModal: openModalSpy,
    openSpacePage: openSpacePageSpy
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({
    memorySnapshot: initialStore.memorySnapshot,
    memorySnapshotError: initialStore.memorySnapshotError,
    workspaceSessionReady: initialStore.workspaceSessionReady,
    workspaceSpaceAnalysis: initialStore.workspaceSpaceAnalysis,
    workspaceSpaceScanProgress: initialStore.workspaceSpaceScanProgress,
    workspaceSpaceScanError: initialStore.workspaceSpaceScanError,
    workspaceSpaceScanning: initialStore.workspaceSpaceScanning,
    refreshWorkspaceSpace: initialStore.refreshWorkspaceSpace,
    cancelWorkspaceSpaceScan: initialStore.cancelWorkspaceSpaceScan,
    openModal: initialStore.openModal,
    openSpacePage: initialStore.openSpacePage
  })
})

it('renders OrphanTerminalsBanner only when orphanCount > 0 and wires End all and Cleanup', () => {
  const onEndOrphans = vi.fn().mockResolvedValue(undefined)
  const onOpenCleanup = vi.fn()

  const { rerender } = render(
    <OrphanTerminalsBanner
      orphanCount={0}
      endingOrphans={false}
      onEndOrphans={onEndOrphans}
      onOpenCleanup={onOpenCleanup}
      t={testTranslate}
    />
  )
  expect(screen.queryByText(/orphan terminal/i)).toBeNull()

  rerender(
    <OrphanTerminalsBanner
      orphanCount={2}
      endingOrphans={false}
      onEndOrphans={onEndOrphans}
      onOpenCleanup={onOpenCleanup}
      t={testTranslate}
    />
  )
  expect(screen.getByText('2 orphan terminals')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'End 2 terminals with no tab' }))
  expect(onEndOrphans).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: 'Cleanup' }))
  expect(onOpenCleanup).toHaveBeenCalledTimes(1)
})

it('renders Cleanup panel cards with zero/active orphan states, actionError, and Space scanning states', () => {
  const onEndOrphans = vi.fn().mockResolvedValue(undefined)
  const onOpenWorkspaceCleanup = vi.fn()
  const onOpenSpaceResults = vi.fn()

  const { rerender } = render(
    <TooltipProvider>
      <ResourceUsageCleanupPanel
        orphanCount={0}
        endingOrphans={false}
        actionError={null}
        onEndOrphans={onEndOrphans}
        onOpenWorkspaceCleanup={onOpenWorkspaceCleanup}
        onOpenSpaceResults={onOpenSpaceResults}
        t={testTranslate}
      />
    </TooltipProvider>
  )

  expect(screen.getByText('Orphan terminals')).toBeTruthy()
  expect(screen.getByText('No orphan terminals')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'End all' }) as HTMLButtonElement).disabled).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Clean up' }))
  expect(onOpenWorkspaceCleanup).toHaveBeenCalledTimes(1)

  expect(screen.getByText('Beta')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Scan' }))
  expect(refreshWorkspaceSpaceSpy).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  expect(onOpenSpaceResults).toHaveBeenCalledTimes(1)

  act(() => {
    useAppStore.setState({ workspaceSpaceScanning: true })
  })
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(cancelWorkspaceSpaceScanSpy).toHaveBeenCalledTimes(1)

  act(() => {
    useAppStore.setState({ workspaceSpaceScanning: false, workspaceSpaceAnalysis: SCANNED_SPACE })
  })
  expect(screen.getByRole('button', { name: 'Rescan' })).toBeTruthy()

  rerender(
    <TooltipProvider>
      <ResourceUsageCleanupPanel
        orphanCount={3}
        endingOrphans={false}
        actionError="Could not end terminal."
        onEndOrphans={onEndOrphans}
        onOpenWorkspaceCleanup={onOpenWorkspaceCleanup}
        onOpenSpaceResults={onOpenSpaceResults}
        t={testTranslate}
      />
    </TooltipProvider>
  )

  expect(screen.getByRole('alert').textContent).toBe('Could not end terminal.')
  expect(screen.getByText('3 orphan terminals')).toBeTruthy()
  expect(screen.getByText('Running with no open tab')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'End 3 terminals with no tab' }))
  expect(onEndOrphans).toHaveBeenCalledTimes(1)
})

it('shows Cleanup tab with live orphan badge, removes Resources bottom footer, and wires Cleanup actions', async () => {
  render(
    <TooltipProvider>
      <ResourceUsageStatusSegment />
    </TooltipProvider>
  )

  fireEvent.click(screen.getByRole('button', { name: /resource manager/i }))

  const cleanupTab = await screen.findByRole('tab', { name: /Cleanup/i })
  await waitFor(() => {
    expect(cleanupTab.textContent).toContain('2')
  })

  // Buried bottom footer rows are removed from the Resources tab.
  expect(screen.queryByText('Clean up workspaces')).toBeNull()
  expect(screen.queryByText('Space')).toBeNull()

  // Urgent orphan banner appears on Resources and switches to Cleanup.
  expect(screen.getByText('2 orphan terminals')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cleanup' }))

  await waitFor(() => {
    expect(cleanupTab.getAttribute('data-state')).toBe('active')
  })

  expect(screen.getByText('Workspaces')).toBeTruthy()
  expect(screen.getByText('Space')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'End 2 terminals with no tab' }))
  await waitFor(() => {
    expect(killMock).toHaveBeenCalledWith('orphan-1')
    expect(killMock).toHaveBeenCalledWith('orphan-2')
  })
})
