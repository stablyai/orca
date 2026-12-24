// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { HostScopedPortHost } from '@/lib/workspace-ports/workspace-port-scan-client'
import { HostScopedPortsPanel } from './host-scoped-ports-panel'

const scan = vi.hoisted(() =>
  vi.fn(async (_host: unknown, _options?: { background?: boolean }) => ({
    executionHostId: 'ssh:box',
    platform: 'linux',
    scannedAt: 0,
    ports: []
  }))
)
vi.mock('@/lib/workspace-ports/workspace-port-scan-client', () => ({
  scanWorkspacePortsOnExecutionHost: scan,
  killWorkspacePortOnExecutionHost: vi.fn()
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('counts opening the panel as use of its host, but not its timer', async () => {
  vi.useFakeTimers()
  const host: HostScopedPortHost = {
    route: { target: { kind: 'environment', environmentId: 'server' }, at: 'ssh:box' },
    executionHostId: 'ssh:box',
    worktreeId: 'repo::/app'
  }
  render(
    <TooltipProvider>
      <HostScopedPortsPanel host={host} isVisible />
    </TooltipProvider>
  )
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(scan.mock.lastCall?.[1]?.background).not.toBe(true)

  await act(() => vi.advanceTimersByTimeAsync(300_000))
  expect(scan.mock.lastCall?.[1]).toEqual({ background: true })
})
