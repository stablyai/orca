// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { runWorkspacePortScanForTarget } from '@/lib/workspace-ports/workspace-port-scan-client'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import { WorkspacePortScanner } from './WorkspacePortScanner'

vi.mock('@/lib/workspace-ports/workspace-port-scan-client', () => ({
  runWorkspacePortScanForTarget: vi.fn()
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('publishes a pending activation alongside a new host without resampling skipped hosts', async () => {
  vi.stubGlobal('api', {
    ...window.api,
    workspacePorts: { onAdvertisedUrlChanged: () => () => {} }
  })
  const cached: WorkspacePortScanResult = { platform: 'linux', scannedAt: 1, ports: [] }
  const fresh = { ...cached, scannedAt: 2 }
  const other = { ...cached, scannedAt: 3 }
  const activation = Promise.withResolvers<WorkspacePortScanResult>()
  let local: WorkspacePortScanResult = { ...cached, skipped: true }
  vi.mocked(runWorkspacePortScanForTarget).mockImplementation(async (target) => {
    if (target.kind === 'local') {
      return local
    }
    return target.environmentId === 'a' ? activation.promise : other
  })
  const a = makeWorktree({ id: 'a::/a', repoId: 'a', runtimeOwnerEnvironmentId: 'a' })
  const b = makeWorktree({ id: 'b::/b', repoId: 'b', runtimeOwnerEnvironmentId: 'b' })
  useAppStore.setState({
    worktreesByRepo: { a: [a] },
    workspacePortScansByKey: { 'environment:a:all': cached }
  })
  await act(async () => {
    render(<WorkspacePortScanner />)
  })
  local = other
  await act(async () => {
    useAppStore.setState({ worktreesByRepo: { a: [a], b: [b] } })
  })
  expect(useAppStore.getState().workspacePortScansByKey).toEqual({
    'environment:a:all': cached,
    'environment:b:all': other
  })
  await act(async () => {
    activation.resolve(fresh)
  })
  expect(useAppStore.getState().workspacePortScansByKey).toEqual({
    'environment:a:all': fresh,
    'environment:b:all': other
  })
})

it('publishes a fresh scan for the first URL after local PTY activation settles', async () => {
  const onAdvertisedUrlChanged = vi.fn<typeof window.api.workspacePorts.onAdvertisedUrlChanged>(
    () => () => {}
  )
  vi.stubGlobal('api', { ...window.api, workspacePorts: { onAdvertisedUrlChanged } })
  const worktree = makeWorktree({ id: 'a::/a', repoId: 'a' })
  useAppStore.setState({ worktreesByRepo: { a: [worktree] } })
  const empty: WorkspacePortScanResult = { platform: 'linux', scannedAt: 1, ports: [] }
  vi.mocked(runWorkspacePortScanForTarget).mockResolvedValue(empty)
  await act(async () => {
    render(<WorkspacePortScanner />)
  })
  const emit = onAdvertisedUrlChanged.mock.calls[0][0]
  await act(async () => emit({ kind: 'first-local-pty' }))

  vi.mocked(runWorkspacePortScanForTarget).mockResolvedValue({ ...empty, scannedAt: 2 })
  await act(async () => emit({ worktreeId: worktree.id, port: 3000 }))
  expect(useAppStore.getState().workspacePortScansByKey['local:all'].scannedAt).toBe(2)
})

it('clears a lost host on its first skipped reply but keeps a failure the host reported', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('api', {
    ...window.api,
    workspacePorts: { onAdvertisedUrlChanged: () => () => {} }
  })
  const external = {
    kind: 'external' as const,
    id: 'tcp:5432',
    port: 5432,
    bindHost: '127.0.0.1',
    connectHost: '127.0.0.1',
    protocol: 'unknown' as const
  }
  const skipped: WorkspacePortScanResult = {
    platform: 'linux',
    scannedAt: 9,
    ports: [],
    skipped: true
  }
  const brokenScan = { ...skipped, skipped: undefined, unavailableReason: 'lsof failed' }
  const replies: Record<string, () => Promise<WorkspacePortScanResult>> = {
    lost: () => Promise.reject(new Error('offline')),
    broken: () => Promise.resolve(brokenScan)
  }
  vi.mocked(runWorkspacePortScanForTarget).mockImplementation((target) =>
    target.kind === 'local' ? Promise.resolve(skipped) : replies[target.environmentId]()
  )
  const scans = () => useAppStore.getState().workspacePortScansByKey
  const poll = () => act(() => vi.advanceTimersByTimeAsync(120_000))
  useAppStore.setState({
    worktreesByRepo: {
      a: [makeWorktree({ id: 'a::/a', repoId: 'a', runtimeOwnerEnvironmentId: 'lost' })],
      b: [makeWorktree({ id: 'b::/b', repoId: 'b', runtimeOwnerEnvironmentId: 'broken' })]
    },
    workspacePortScansByKey: {
      'environment:lost:all': { platform: 'linux', scannedAt: 1, ports: [external] }
    }
  })
  await act(async () => {
    render(<WorkspacePortScanner />)
  })
  // Two misses with a reply between them are not an outage.
  replies.lost = () => Promise.resolve(skipped)
  await poll()
  const missThenReply = vi
    .fn(() => Promise.resolve(skipped))
    .mockRejectedValueOnce(new Error('offline'))
  replies.lost = missThenReply
  await poll()
  expect(missThenReply.mock.calls.length).toBeGreaterThan(1)
  expect(scans()['environment:lost:all'].ports).toEqual([external])

  replies.lost = () => Promise.reject(new Error('offline'))
  await poll()
  expect(scans()['environment:lost:all'].unavailableReason).toBe('offline')

  replies.lost = () => Promise.resolve(skipped)
  replies.broken = () => Promise.resolve(skipped)
  await poll()
  expect(scans()['environment:lost:all'].unavailableReason).toBeUndefined()
  expect(scans()['environment:broken:all'].unavailableReason).toBe('lsof failed')
})
