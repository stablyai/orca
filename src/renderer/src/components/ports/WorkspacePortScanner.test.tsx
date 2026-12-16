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
