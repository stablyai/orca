// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store'
import { resolveInitialAiVaultHostScope, useAiVaultPanelHostScope } from './ai-vault-host-scope'
import { isAiVaultScopeListAskedByPerson } from './ai-vault-host-scope-choice'
import {
  AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
  readAiVaultViewOptions
} from './ai-vault-view-options-persistence'
import { useAiVaultPanelScope } from './use-ai-vault-panel-scope'
import {
  getPersistedAiVaultExecutionHostScope,
  setPersistedAiVaultExecutionHostScope,
  usePersistedAiVaultViewOptions
} from './use-persisted-ai-vault-view-options'

const catalog = { folderWorkspaces: [], projectGroups: [], repos: [], worktreesByRepo: {} }
const workspace = { activeWorktreePath: '/repo', activeProjectKey: 'project-1' }
const noWorkspace = { activeWorktreePath: null, activeProjectKey: null }

function storeOptions(options: Record<string, unknown>): void {
  window.localStorage.setItem(AI_VAULT_VIEW_OPTIONS_STORAGE_KEY, JSON.stringify(options))
}

afterEach(() => {
  cleanup()
  window.localStorage.removeItem(AI_VAULT_VIEW_OPTIONS_STORAGE_KEY)
  useAppStore.setState({ runtimeEnvironments: [] })
})

it('rejects corrupt scope preferences without widening a search to all hosts', () => {
  for (const executionHostScope of [
    'bad',
    'runtime:unresolved-owner',
    'runtime:%75nresolved-owner',
    'ssh:\ud800',
    42
  ]) {
    storeOptions({ scope: 'bad', executionHostScope, sort: 'created' })
    expect(readAiVaultViewOptions()).toMatchObject({
      scope: 'workspace',
      executionHostScope: null,
      sort: 'created'
    })
  }
})

it('uses an SSH choice saved by another window between mounts even if it matches the default', () => {
  setPersistedAiVaultExecutionHostScope('all')
  storeOptions({ executionHostScope: 'ssh:dev' })
  expect(
    resolveInitialAiVaultHostScope({
      persistedExecutionHostScope: getPersistedAiVaultExecutionHostScope(),
      defaultExecutionHostScope: 'ssh:dev',
      activeExecutionHostScope: 'ssh:dev'
    })
  ).toEqual({ executionHostScope: 'ssh:dev', usedPersistedScope: true })
})

function usePanel(local: boolean) {
  return {
    ...useAiVaultPanelScope({ ...workspace, local }),
    ...useAiVaultPanelHostScope(null, catalog),
    ...usePersistedAiVaultViewOptions(local ? ['claude'] : undefined)
  }
}

it('round-trips sidebar and /resume choices through independent writes and view resets', () => {
  const sidebar = renderHook(() => usePanel(false))
  act(() => {
    sidebar.result.current.handleScopeChange('project')
    sidebar.result.current.onExecutionHostScopeChange('all')
    sidebar.result.current.toggleGroup('sidebar')
  })
  const resume = renderHook(() => usePanel(true))
  expect(resume.result.current).toMatchObject({ scope: 'project', executionHostScope: 'all' })
  act(() => {
    resume.result.current.toggleGroup('dialog')
    resume.result.current.handleScopeChange('all')
    resume.result.current.onExecutionHostScopeChange('local')
    sidebar.result.current.resetViewOptions()
  })
  expect(sidebar.result.current.scope).toBe('all')
  expect(readAiVaultViewOptions().executionHostScope).toBe('local')
  sidebar.unmount()
  resume.unmount()
  const reopened = renderHook(() => usePanel(false))
  expect(reopened.result.current).toMatchObject({
    scope: 'all',
    executionHostScope: 'local',
    collapsedGroups: new Set(['sidebar'])
  })
})

it('keeps a saved scope through missing context and temporary search widening', () => {
  storeOptions({ scope: 'project' })
  const panel = renderHook(
    (available: boolean) => useAiVaultPanelScope(available ? workspace : noWorkspace),
    { initialProps: false }
  )
  expect(panel.result.current.scope).toBe('all')
  panel.rerender(true)
  expect(panel.result.current.scope).toBe('project')
  act(() => panel.result.current.setTransientScope('all'))
  expect(panel.result.current.scope).toBe('all')
  expect(readAiVaultViewOptions().scope).toBe('project')
  act(() => panel.result.current.handleScopeChange('workspace'))
  expect(panel.result.current.scope).toBe('workspace')
  panel.rerender(false)
  expect(panel.result.current.scope).toBe('all')
  expect(readAiVaultViewOptions().scope).toBe('workspace')
})

it('restores a late WSL host only on remount and preserves the preference on disconnect', () => {
  storeOptions({ executionHostScope: 'runtime:wsl:Ubuntu' })
  const first = renderHook(() => useAiVaultPanelHostScope(null, catalog))
  expect(first.result.current.executionHostScope).toBe('local')
  act(() => {
    useAppStore.setState({ runtimeEnvironments: [publicRuntimeEnvironment({ id: 'wsl:Ubuntu' })] })
  })
  expect(first.result.current.executionHostScope).toBe('local')
  first.unmount()
  const next = renderHook(() => useAiVaultPanelHostScope(null, catalog))
  expect(next.result.current.executionHostScope).toBe('runtime:wsl%3AUbuntu')
  expect(isAiVaultScopeListAskedByPerson('runtime:wsl%3AUbuntu')).toBe(false)
  act(() => {
    useAppStore.setState({ runtimeEnvironments: [] })
  })
  expect(next.result.current.executionHostScope).toBe('local')
  expect(readAiVaultViewOptions().executionHostScope).toBe('runtime:wsl%3AUbuntu')
})
