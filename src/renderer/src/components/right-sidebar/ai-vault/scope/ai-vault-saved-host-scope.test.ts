import { describe, expect, it } from 'vitest'
import {
  AI_VAULT_HOST_SCOPE_STORAGE_KEY,
  nextAiVaultSavedHostScope,
  readAiVaultSavedHostScope,
  resolveAiVaultHostScope,
  writeAiVaultSavedHostScope
} from './ai-vault-saved-host-scope'

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key)
  }
}

describe('saved Session History host', () => {
  it('round-trips a pick and clears it when the person goes back to following the workspace', () => {
    const storage = memoryStorage()
    writeAiVaultSavedHostScope('all', storage)
    expect(readAiVaultSavedHostScope(storage)).toBe('all')
    writeAiVaultSavedHostScope('runtime:server-1', storage)
    expect(readAiVaultSavedHostScope(storage)).toBe('runtime:server-1')
    writeAiVaultSavedHostScope(null, storage)
    expect(readAiVaultSavedHostScope(storage)).toBeNull()
  })

  it('ignores a stored value that is not a host', () => {
    expect(
      readAiVaultSavedHostScope(memoryStorage({ [AI_VAULT_HOST_SCOPE_STORAGE_KEY]: 'bogus' }))
    ).toBeNull()
  })

  it('opens on the saved host while it is in the menu, and on the default once it is gone', () => {
    const base = {
      savedScope: 'runtime:server-1' as const,
      activeExecutionHostScope: null,
      defaultExecutionHostScope: 'local' as const
    }
    expect(
      resolveAiVaultHostScope({ ...base, availableExecutionHostScopes: ['runtime:server-1'] })
    ).toBe('runtime:server-1')
    expect(resolveAiVaultHostScope({ ...base, availableExecutionHostScopes: [] })).toBe('local')
    expect(resolveAiVaultHostScope({ ...base, savedScope: 'all' })).toBe('all')
    expect(resolveAiVaultHostScope({ ...base, savedScope: null })).toBe('local')
  })

  it('follows the workspace only when its own host is picked with a workspace tab open', () => {
    const pick = { nextScope: 'local' as const, defaultExecutionHostScope: 'local' as const }
    expect(nextAiVaultSavedHostScope({ ...pick, workspaceOpen: true })).toBeNull()
    // No tab open: the last-visited workspace only supplies the default, so This Mac stays picked.
    expect(nextAiVaultSavedHostScope({ ...pick, workspaceOpen: false })).toBe('local')
    expect(
      nextAiVaultSavedHostScope({
        nextScope: 'all',
        defaultExecutionHostScope: 'all',
        workspaceOpen: true
      })
    ).toBe('all')
    expect(
      nextAiVaultSavedHostScope({
        nextScope: 'runtime:server-1',
        defaultExecutionHostScope: 'local',
        workspaceOpen: true
      })
    ).toBe('runtime:server-1')
  })
})
