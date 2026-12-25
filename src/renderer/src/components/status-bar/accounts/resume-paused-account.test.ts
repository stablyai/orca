// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { resumePausedAccount } from './resume-paused-account'

const calls = vi.hoisted((): string[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    calls.push(method)
    await Promise.resolve()
    return { settings: { pausedAccounts: { codex: ['a', 'b'] } } }
  }
}))

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

it('keeps both accounts resumed when two saves overlap, also after one fails', async () => {
  const save = vi.fn(async (updates: object) => {
    const fails = save.mock.calls.length === 1
    await Promise.resolve()
    if (fails) {
      throw new Error('Disk full')
    }
    useAppStore.setState((state) => ({ settings: { ...state.settings!, ...updates } }))
  })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/me'), pausedAccounts: { codex: ['a', 'b', 'c'] } },
    updateSettingsOrThrow: save
  })
  const failed = resumePausedAccount({ kind: 'local' }, 'codex', 'c')
  const first = resumePausedAccount({ kind: 'local' }, 'codex', 'a')
  const second = resumePausedAccount({ kind: 'local' }, 'codex', 'b')
  await expect(failed).rejects.toThrow('Disk full')
  await Promise.all([first, second])
  expect(useAppStore.getState().settings?.pausedAccounts).toEqual({ codex: ['c'] })
})

it('never sends a waiting resume to the machine that replaced its host', async () => {
  const host = { id: 'server', createdAt: 1 }
  replaceRuntimeEnvironmentRevisions([host])
  const target = { kind: 'environment' as const, environmentId: 'server' }
  const first = resumePausedAccount(target, 'codex', 'a')
  const waiting = resumePausedAccount(target, 'codex', 'b')
  replaceRuntimeEnvironmentRevisions([host], { retired: ['server'], sameHost: [] })
  await expect(first).rejects.toThrow()
  await expect(waiting).rejects.toThrow()
  expect(calls).not.toContain('settings.update')
})
