// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { useAppStore } from '@/store/index'
import { describe, expect, it } from 'vitest'
import { getSetupScriptPromptDismissalKey } from '@/runtime/repo-hooks/setup-script-prompt'
import {
  resolveSetupScriptPromptDismissal,
  useSetupScriptPromptDismissal
} from './useSetupScriptPromptDismissal'

describe('resolveSetupScriptPromptDismissal', () => {
  it('keeps a recipe dismissal across workspaces without leaking a local dismissal to an SSH twin', () => {
    const firstWorkspace = resolveSetupScriptPromptDismissal(
      { id: 'vm-checkout-1', connectionId: null, executionHostId: 'runtime:env-1' },
      'source-repo',
      []
    )
    expect(firstWorkspace.isDismissed).toBe(false)
    const dismissed = [getSetupScriptPromptDismissalKey(firstWorkspace.dismissalRepoHostIdentity)]

    const nextWorkspace = resolveSetupScriptPromptDismissal(
      { id: 'vm-checkout-2', connectionId: null, executionHostId: 'runtime:env-2' },
      'source-repo',
      dismissed
    )
    expect(nextWorkspace.isDismissed).toBe(true)

    const local = resolveSetupScriptPromptDismissal(
      { id: 'repo', connectionId: null, executionHostId: null },
      undefined,
      []
    )
    const sshTwin = resolveSetupScriptPromptDismissal(
      { id: 'repo', connectionId: 'ssh-target', executionHostId: null },
      undefined,
      [getSetupScriptPromptDismissalKey(local.dismissalRepoHostIdentity)]
    )
    expect(sshTwin.isDismissed).toBe(false)
  })
})

it.each([
  { source: 'source', expected: 'local\0source' },
  { source: null, expected: 'runtime:env\0checkout' }
])(
  'withholds the checkout key across catalog failures until refocus resolves to $source',
  async ({ source, expected }) => {
    const originalApi = window.api
    const records = source
      ? [
          {
            id: 'vm',
            workspaceId: 'workspace',
            repoId: source,
            recipeId: 'recipe',
            status: 'running',
            cleanupStatus: 'not_started',
            createdAt: 1,
            updatedAt: 1
          }
        ]
      : []
    let unavailable = true
    const listRuntimes = async () => {
      if (unavailable) {
        throw new Error('catalog unavailable')
      }
      return records
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ephemeralVm: { listRuntimes } }
    })
    try {
      const { result } = renderHook(() =>
        useSetupScriptPromptDismissal({
          activeRepo: {
            id: 'checkout',
            executionHostId: 'runtime:env',
            path: '/repo',
            displayName: 'repo',
            kind: 'git',
            badgeColor: '#888',
            addedAt: 1
          },
          activeWorktreeId: 'workspace',
          activeWorktree: { repoId: 'checkout' }
        })
      )
      expect(result.current).toBeNull()
      await act(async () => {
        await expect(useAppStore.getState().refreshEphemeralVmRuntimes()).rejects.toThrow(
          'catalog unavailable'
        )
      })
      expect(result.current).toBeNull()
      unavailable = false
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(result.current?.dismissalRepoHostIdentity).toBe(expected)
    } finally {
      cleanup()
      Object.defineProperty(window, 'api', { configurable: true, value: originalApi })
      useAppStore.setState(useAppStore.getInitialState(), true)
    }
  }
)
