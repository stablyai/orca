import { expect, it } from 'vitest'
import { resolveRuntimeSelection, selectWslAccount } from '#shared/agent-accounts/runtime-selection'

it('matches saved WSL account choices across distro spellings', () => {
  const read = (wsl: Record<string, string | null>, wslDistro: string) =>
    resolveRuntimeSelection({ host: null, wsl }, { runtime: 'wsl', wslDistro })

  const saved = { Ubuntu: 'a', ubuntu: 'b' }
  expect(read(saved, 'ubuntu')).toEqual({ kind: 'selected', accountId: 'b' })
  expect(read({ Ubuntu: 'a' }, 'ubuntu')).toEqual({ kind: 'selected', accountId: 'a' })
  expect(read(saved, 'UBUNTU')).toEqual({ kind: 'conflict' })
  expect(selectWslAccount(saved, 'UBUNTU', 'c')).toEqual({ Ubuntu: 'c', ubuntu: 'c' })

  const withSystemDefault = { Ubuntu: 'a', ubuntu: null }
  expect(read(withSystemDefault, 'ubuntu')).toEqual({ kind: 'selected', accountId: null })
  expect(read(withSystemDefault, 'UBUNTU')).toEqual({ kind: 'conflict' })
  expect(selectWslAccount(saved, 'UBUNTU', null)).toEqual({ Ubuntu: null, ubuntu: null })
})
