import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import * as runtimeHooksClient from './runtime-hooks-client'
import { isDesktopHookRepoTrusted } from './hook-script-confirmation'
import { ensureHooksApproved } from './ensure-hooks-confirmed'

function stateWith(kind: 'git' | 'folder', trust: AppState['trustedOrcaHooks']): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check reads only repos, projectGroups and trustedOrcaHooks.
  return {
    repos: [{ id: 'r1', path: '/projects/shared', displayName: 'shared', kind }],
    projectGroups: [],
    trustedOrcaHooks: trust
  } as unknown as AppState
}

const setupApproved = { r1: { setup: { contentHash: 'h', approvedAt: 1 } } }

describe('isDesktopHookRepoTrusted', () => {
  it('a setup approval does not approve a folder archive', () => {
    expect(
      isDesktopHookRepoTrusted(stateWith('folder', setupApproved), 'r1', 'workspace', 'archive')
    ).toBe(false)
    expect(
      isDesktopHookRepoTrusted(stateWith('git', setupApproved), 'r1', 'workspace', 'archive')
    ).toBe(true)
    const all = { r1: { ...setupApproved.r1, all: { approvedAt: 1 } } }
    expect(isDesktopHookRepoTrusted(stateWith('folder', all), 'r1', 'workspace', 'archive')).toBe(
      true
    )
  })
})

describe('ensureHooksApproved trust lookup', () => {
  function promptState(overrides: Record<string, unknown>) {
    let openedModalData: Record<string, unknown> | undefined
    const openModal = vi.fn((_name: string, data: Record<string, unknown>) => {
      openedModalData = data
      const onResolve = data.onResolve
      if (typeof onResolve === 'function') {
        onResolve('run')
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests provide the slice fields read by hook confirmation.
    const state = {
      repos: [],
      projectGroups: [],
      trustedOrcaHooks: {},
      sshTargetLabels: new Map<string, string>(),
      removedSshTargetLabels: new Map<string, string>(),
      runtimeEnvironments: [],
      settings: null,
      openModal,
      closeModal: vi.fn(),
      ...overrides
    } as unknown as AppState
    return { state, getOpenedModalData: () => openedModalData }
  }

  it('names the runtime owner host in the prompt and keeps the shared-folder guard', async () => {
    const checkSpy = vi.spyOn(runtimeHooksClient, 'checkRuntimeHooks').mockResolvedValue({
      status: 'ok',
      hasHooks: true,
      mayNeedUpdate: false,
      hooks: { scripts: { archive: 'rm -rf build' } }
    })
    // The renderer row carries no runtime host; resolving trust on runtime:env-build would miss
    // the folder, drop the shared-folder guard, and let the earlier setup approval skip this prompt.
    const { state, getOpenedModalData } = promptState({
      repos: [{ id: 'r-folder', path: '/work/shared', displayName: 'shared', kind: 'folder' }],
      runtimeEnvironments: [{ id: 'env-build', name: 'Build Server' }],
      trustedOrcaHooks: { 'r-folder': { setup: { contentHash: 'setup-hash', approvedAt: 1 } } }
    })

    const approval = await ensureHooksApproved(state, 'r-folder', 'archive', undefined, 'env-build')
    expect(checkSpy).toHaveBeenCalledWith('runtime:env-build', 'r-folder', {})
    expect(approval.approvedContentHash).toBeDefined()
    expect(getOpenedModalData()).toMatchObject({
      sharedFolder: '/work/shared',
      executionHostName: 'Build Server'
    })
    checkSpy.mockRestore()
  })

  it('names no host for a VM recipe from a WSL repo, since recipes run on the desktop', async () => {
    const checkSpy = vi.spyOn(runtimeHooksClient, 'checkRuntimeHooks').mockResolvedValue({
      status: 'ok',
      hasHooks: true,
      mayNeedUpdate: false,
      hooks: {
        scripts: {},
        environmentRecipes: [{ id: 'dev', name: 'Dev VM', create: './create-vm.sh' }]
      }
    })
    const { state, getOpenedModalData } = promptState({
      repos: [
        {
          id: 'r-wsl',
          path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj',
          displayName: 'proj',
          kind: 'git'
        }
      ]
    })

    await ensureHooksApproved(state, 'r-wsl', 'vmRecipe')
    expect(getOpenedModalData()).toMatchObject({ scriptKind: 'vmRecipe' })
    expect(getOpenedModalData()).not.toHaveProperty('executionHostName')
    checkSpy.mockRestore()
  })
})
