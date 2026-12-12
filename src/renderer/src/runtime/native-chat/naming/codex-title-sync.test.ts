import { expect, it, vi } from 'vitest'
import { refreshCodexTitle } from './codex-title-sync'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))

vi.mock('@/store', () => ({ useAppStore: {} }))
vi.mock('@/components/bots/bot-workspace', () => ({ isBotChatTab: () => false }))
vi.mock('../host-capabilities/structured-agent-session-host-support', () => ({
  structuredAgentSessionHostSupports: () => true
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

it('returns a new observation to callers arriving after the first read started', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const conflict = { local: 'Orca', external: 'Desktop', token: 'new' }
  callRuntimeRpc
    .mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return { conflict: null }
    })
    .mockResolvedValueOnce({ conflict })
  const refresh = () => refreshCodexTitle({ kind: 'local' }, 'chat')
  const beforeFocus = refresh()
  await started.promise
  const pane = refresh()
  const tabs = refresh()
  release.resolve()
  expect(await Promise.all([beforeFocus, pane, tabs])).toEqual([null, conflict, conflict])
})

it('keeps an unavailable recovery separate from a confirmed resolution', async () => {
  const target = { kind: 'local' } as const
  callRuntimeRpc
    .mockRejectedValueOnce(new Error('choice failed'))
    .mockResolvedValueOnce({ observed: false, conflict: null })
    .mockResolvedValueOnce({ observed: true, conflict: null })
  await expect(
    refreshCodexTitle(target, 'retry', { token: 'conflict', keep: 'local' })
  ).rejects.toThrow()
  await expect(refreshCodexTitle(target, 'retry')).rejects.toThrow()
  await expect(refreshCodexTitle(target, 'retry')).resolves.toBeNull()
})
