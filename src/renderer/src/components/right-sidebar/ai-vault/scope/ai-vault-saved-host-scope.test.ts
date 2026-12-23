// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostScope } from '../../../../../../shared/execution-host/execution-host'
import {
  AI_VAULT_HOST_SCOPE_STORAGE_KEY,
  nextAiVaultSavedHostScope,
  readAiVaultSavedHostScope,
  resolveAiVaultHostScope,
  writeAiVaultSavedHostScope
} from './ai-vault-saved-host-scope'

vi.mock('@/store/index', async () => ({
  useAppStore: (await import('zustand')).create(() => ({ runtimeEnvironments: [] }))
}))
// Workspace w1 runs on the paired server; any other workspace is local.
vi.mock('@/lib/agent-session/resume/history/ai-vault-resume-target', () => ({
  getAiVaultResumeWorkspaceExecutionHostId: (_state: unknown, workspaceId: string | null) =>
    workspaceId === 'w1' ? 'runtime:server-1' : workspaceId === null ? null : 'local'
}))
const { useAiVaultExecutionHostScope } = await import('./ai-vault-host-scope')
const { useAiVaultPanelQuery } = await import('./use-ai-vault-panel-query')

const noWorkspaces = { folderWorkspaces: [], projectGroups: [], repos: [], worktreesByRepo: {} }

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

describe('saved Session History host listed after the panel opens', () => {
  afterEach(() => {
    cleanup()
    window.localStorage.clear()
  })

  function renderHostScope(queryTyped: boolean) {
    const noHosts: ExecutionHostScope[] = []
    window.localStorage.setItem(AI_VAULT_HOST_SCOPE_STORAGE_KEY, 'runtime:server-1')
    return renderHook(
      (props: { hosts: ExecutionHostScope[]; queryTyped: boolean }) =>
        useAiVaultExecutionHostScope({
          activeWorktreeId: null,
          workspaceOpen: false,
          queryTyped: props.queryTyped,
          resumeTargetState: noWorkspaces,
          availableExecutionHostScopes: props.hosts
        }),
      { initialProps: { hosts: noHosts, queryTyped } }
    )
  }

  it('restores the saved host once it is listed', () => {
    const { result, rerender } = renderHostScope(false)
    expect(result.current.executionHostScope).toBe('local')
    rerender({ hosts: ['runtime:server-1'], queryTyped: false })
    expect(result.current.executionHostScope).toBe('runtime:server-1')
  })

  it('keeps a search typed on the fallback host there when the saved host is listed', () => {
    const { result, rerender } = renderHostScope(true)
    expect(result.current.executionHostScope).toBe('local')
    rerender({ hosts: ['runtime:server-1'], queryTyped: true })
    expect(result.current.executionHostScope).toBe('local')
    // The next panel still opens on the saved host.
    expect(window.localStorage.getItem(AI_VAULT_HOST_SCOPE_STORAGE_KEY)).toBe('runtime:server-1')
  })

  it('keeps a search typed after the panel opens on the fallback host there', () => {
    const { result, rerender } = renderHostScope(false)
    rerender({ hosts: [], queryTyped: true })
    expect(result.current.executionHostScope).toBe('local')
    expect(window.localStorage.getItem(AI_VAULT_HOST_SCOPE_STORAGE_KEY)).toBe('runtime:server-1')
    rerender({ hosts: ['runtime:server-1'], queryTyped: true })
    expect(result.current.executionHostScope).toBe('local')
  })

  it('keeps a search on the restored host when that host leaves the menu', () => {
    const { result, rerender } = renderHostScope(false)
    rerender({ hosts: ['runtime:server-1'], queryTyped: false })
    rerender({ hosts: ['runtime:server-1'], queryTyped: true })
    rerender({ hosts: [], queryTyped: true })
    expect(result.current.executionHostScope).toBe('runtime:server-1')
    // Once the search is cleared, the list falls back to a host still in the menu.
    rerender({ hosts: [], queryTyped: false })
    expect(result.current.executionHostScope).toBe('local')
  })

  it('keeps the saved host when a search is cleared by a workspace switch', () => {
    const noHosts: ExecutionHostScope[] = []
    window.localStorage.setItem(AI_VAULT_HOST_SCOPE_STORAGE_KEY, 'runtime:server-1')
    const { result, rerender } = renderHook(
      (props: { workspaceId: string; hosts: ExecutionHostScope[] }) => {
        const [query, setQuery] = useAiVaultPanelQuery('', {
          preferredScope: 'workspace',
          activeWorktreeId: props.workspaceId,
          activeProjectKey: null
        })
        const host = useAiVaultExecutionHostScope({
          activeWorktreeId: props.workspaceId,
          workspaceOpen: true,
          queryTyped: query.trim() !== '',
          resumeTargetState: noWorkspaces,
          availableExecutionHostScopes: props.hosts
        })
        return { ...host, setQuery }
      },
      { initialProps: { workspaceId: 'w1', hosts: noHosts } }
    )
    expect(result.current.executionHostScope).toBe('runtime:server-1')
    act(() => result.current.setQuery('deploy'))
    rerender({ workspaceId: 'w2', hosts: [] })
    expect(result.current.executionHostScope).toBe('local')
    rerender({ workspaceId: 'w2', hosts: ['runtime:server-1'] })
    expect(result.current.executionHostScope).toBe('runtime:server-1')
  })
})
