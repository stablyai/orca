// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { resumePausedAccount } from './resume-paused-account'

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
