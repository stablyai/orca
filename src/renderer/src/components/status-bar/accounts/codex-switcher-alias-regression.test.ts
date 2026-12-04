import { expect, it } from 'vitest'
import { buildCodexStatusSwitchGroups } from './status-bar-codex-accounts'

it('preserves the exact-case active selection for conflicting WSL aliases in the existing switcher', () => {
  const state = {
    accounts: [],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'u', ubuntu: 'v' } }
  }
  const groups = buildCodexStatusSwitchGroups(state, { runtime: 'wsl', wslDistro: 'Ubuntu' })
  for (const name of ['Ubuntu', 'ubuntu']) {
    const group = groups.find((item) => item.runtimeTarget.wslDistro === name)
    expect(group?.targets.find((item) => item.id === null)?.active).toBe(false)
  }
})
