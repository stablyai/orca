// @vitest-environment happy-dom
// Only the user's Refresh may start a remote host's stopped WSL distro; a poll must not.
import { expect, it, vi } from 'vitest'
import { createTestStore } from '../../testing/app-store-test-fixture'

const callRuntimeRpc = vi.hoisted(() =>
  vi.fn<(target: unknown, method: string, params: Record<string, unknown>) => Promise<unknown>>()
)
vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

it('carries wakeWslDistro on the environment prChecks call for Refresh and not for a poll', async () => {
  callRuntimeRpc.mockResolvedValue([])
  const sourceContext = {
    kind: 'task-source' as const,
    provider: 'github' as const,
    projectId: 'project-1',
    hostId: 'runtime:env-1' as const,
    repoId: 'runtime-repo-1'
  }
  const store = createTestStore().getState()

  await store.fetchPRChecks('/repo', 7, 'feature', undefined, null, {
    sourceContext,
    background: true
  })
  await store.fetchPRChecks('/repo', 7, 'feature', undefined, null, {
    sourceContext,
    userRefresh: true,
    wakeWslDistro: true
  })

  const [poll, refresh] = callRuntimeRpc.mock.calls.filter(
    ([, method]) => method === 'github.prChecks'
  )
  expect(poll?.[2]).not.toHaveProperty('wakeWslDistro')
  expect(refresh?.[2]).toEqual(expect.objectContaining({ wakeWslDistro: true }))
})
