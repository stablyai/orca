// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Translate } from '@/i18n/use-translate'
import type { WorkspaceSpaceAnalysis } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { useAppStore } from '../../../../store/index'
import type { AppState } from '../../../../store/types'
import { OrphanTerminalsBanner, ResourceUsageCleanupPanel } from './resource-usage-cleanup-panel'

const testTranslate: Translate = (key, defaultValue, options) => {
  const count = options?.count
  const template =
    count === 1 && typeof options?.defaultValue_one === 'string'
      ? options.defaultValue_one
      : (defaultValue ?? key)
  return count === undefined ? template : template.replace('{{count}}', String(count))
}

const SCANNED_SPACE: WorkspaceSpaceAnalysis = {
  scannedAt: 1_700_000_000_000,
  totalSizeBytes: 10 * 1024 ** 3,
  reclaimableBytes: 4 * 1024 ** 3,
  worktreeCount: 6,
  scannedWorktreeCount: 6,
  unavailableWorktreeCount: 0,
  repos: [],
  worktrees: []
}

let refreshWorkspaceSpaceSpy: ReturnType<typeof vi.fn<AppState['refreshWorkspaceSpace']>>
let cancelWorkspaceSpaceScanSpy: ReturnType<typeof vi.fn<AppState['cancelWorkspaceSpaceScan']>>

const initialStore = useAppStore.getState()

beforeEach(() => {
  refreshWorkspaceSpaceSpy = vi
    .fn<AppState['refreshWorkspaceSpace']>()
    .mockResolvedValue(SCANNED_SPACE)
  cancelWorkspaceSpaceScanSpy = vi
    .fn<AppState['cancelWorkspaceSpaceScan']>()
    .mockResolvedValue(true)

  useAppStore.setState({
    workspaceSpaceAnalysis: null,
    workspaceSpaceScanProgress: null,
    workspaceSpaceScanError: null,
    workspaceSpaceScanning: false,
    refreshWorkspaceSpace: refreshWorkspaceSpaceSpy,
    cancelWorkspaceSpaceScan: cancelWorkspaceSpaceScanSpy
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({
    workspaceSpaceAnalysis: initialStore.workspaceSpaceAnalysis,
    workspaceSpaceScanProgress: initialStore.workspaceSpaceScanProgress,
    workspaceSpaceScanError: initialStore.workspaceSpaceScanError,
    workspaceSpaceScanning: initialStore.workspaceSpaceScanning,
    refreshWorkspaceSpace: initialStore.refreshWorkspaceSpace,
    cancelWorkspaceSpaceScan: initialStore.cancelWorkspaceSpaceScan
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
  expect(screen.getByRole('button', { name: 'End all' }).hasAttribute('disabled')).toBe(true)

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
