// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { HostScopedPortHost } from '@/lib/workspace-ports/workspace-port-scan-client'
import { HostScopedPortsPanel } from './host-scoped-ports-panel'

const answer = vi.hoisted(() => ({
  executionHostId: 'ssh:box',
  platform: 'linux',
  scannedAt: 0,
  ports: []
}))
const scan = vi.hoisted(() =>
  vi.fn(async (_host: unknown, _options?: { background?: boolean }) => answer)
)
vi.mock('@/lib/workspace-ports/workspace-port-scan-client', () => ({
  scanWorkspacePortsOnExecutionHost: scan,
  killWorkspacePortOnExecutionHost: vi.fn()
}))

afterEach(() => {
  cleanup()
  scan.mockReset().mockResolvedValue(answer)
  vi.useRealTimers()
})

async function openPanel(): Promise<void> {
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
}

it('counts opening the panel as use of its host, but not its timer', async () => {
  await openPanel()
  expect(scan.mock.lastCall?.[1]?.background).not.toBe(true)

  await act(() => vi.advanceTimersByTimeAsync(300_000))
  expect(scan.mock.lastCall?.[1]).toEqual({ background: true })
})

it('shows the answer of a slow opening scan that the timer ran past', async () => {
  const opening = Promise.withResolvers<typeof answer>()
  scan.mockReturnValueOnce(opening.promise)
  scan.mockRejectedValue(new Error('asleep'))
  await openPanel()
  await act(() => vi.advanceTimersByTimeAsync(300_000))
  await act(async () => opening.resolve(answer))
  expect(screen.queryByText('No ports detected')).not.toBeNull()
})
