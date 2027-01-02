// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { uncheckedRuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { useProjectSecretsState } from './use-project-secrets-state'

const initialState = useAppStore.getInitialState()
const project: Project = {
  id: 'repo:r',
  displayName: 'Storefront',
  badgeColor: '#000000',
  sourceRepoIds: ['r'],
  createdAt: 1,
  updatedAt: 1
}
const localRepo: Repo = {
  id: 'r',
  path: '/code/storefront',
  displayName: 'Storefront',
  badgeColor: '#000000',
  addedAt: 1
}
const localSetup: ProjectHostSetup = {
  id: 'r',
  projectId: project.id,
  hostId: 'local',
  repoId: 'r',
  path: localRepo.path,
  displayName: 'Storefront',
  setupState: 'ready',
  setupMethod: 'legacy-repo',
  createdAt: 1,
  updatedAt: 1
}
const boxSetup: ProjectHostSetup = { ...localSetup, hostId: 'runtime:build-box' }
let answers: ((bindings: unknown[]) => void)[] = []
const localReads = vi.fn(async () => [])

function setOffline(offline: boolean): void {
  const unchecked = uncheckedRuntimeHostStatusSnapshot(
    { environmentId: 'build-box', pairingRevision: 1 },
    1
  )
  const snapshot = {
    ...unchecked,
    checkedAt: 1,
    verification: 'unavailable' as const,
    transport: offline ? ('disconnected' as const) : ('ready' as const)
  }
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['build-box', { status: null, checkedAt: 1, snapshot }]])
  })
}

beforeEach(() => {
  answers = []
  localReads.mockClear()
  clearRuntimeCompatibilityCache()
  useAppStore.setState({
    repos: [localRepo, { ...localRepo, executionHostId: 'runtime:build-box' }],
    projects: [project],
    projectHostSetups: [localSetup, boxSetup]
  })
  setOffline(false)
  vi.stubGlobal('api', {
    projects: { listSecretBindings: localReads },
    runtimeEnvironments: {
      call: async ({ method }: { method: string }) =>
        method === 'status.get'
          ? createCompatibleRuntimeStatusResponse()
          : new Promise((resolve) =>
              answers.push((bindings) => resolve({ id: 'x', ok: true, result: { bindings } }))
            )
    }
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(initialState, true)
})

// "Set value" on a list from before the break replaces a value someone saved meanwhile.
it('shows Loading, not the old list, after a reconnect until the computer answers', async () => {
  const { result } = renderHook(() => useProjectSecretsState(project, null, 'runtime:build-box'))
  expect(result.current.valuesState).toBe('loading')
  await waitFor(() => expect(answers).toHaveLength(1))
  await act(async () => answers[0]([]))
  expect(result.current.valuesState).toBe('known')
  act(() => setOffline(true))
  expect(result.current.valuesState).toBe('offline')
  act(() => setOffline(false))
  expect(result.current.valuesState).toBe('loading')
  await waitFor(() => expect(answers).toHaveLength(2))
  await act(async () => answers[1]([{ name: 'API_KEY', kind: 'host-vault' }]))
  expect(result.current.bindings).toHaveLength(1)
})

// A save begun before the break must not hide the list read after it.
it('keeps the new list when a save from before the reconnect ends', async () => {
  setOffline(true)
  const { result } = renderHook(() => useProjectSecretsState(project, null, 'runtime:build-box'))
  const { saveBinding } = result.current
  act(() => setOffline(false))
  await waitFor(() => expect(answers).toHaveLength(1))
  await act(async () => answers[0]([{ name: 'API_KEY', kind: 'host-vault' }]))
  let save = Promise.resolve()
  act(() => {
    save = saveBinding({
      projectId: project.id,
      name: 'API_KEY',
      kind: 'host-vault',
      literalValue: 'made-up'
    })
  })
  await waitFor(() => expect(answers).toHaveLength(2))
  await act(async () => answers[1]([]))
  await waitFor(() => expect(answers).toHaveLength(3))
  expect(result.current.valuesState).toBe('known')
  expect(result.current.bindings).toHaveLength(1)
  await act(async () => {
    answers[2]([{ name: 'API_KEY', kind: 'host-vault' }])
    await save
  })
  expect(result.current.valuesState).toBe('known')
})

// Removing would leave the picked computer's value behind, or overwrite the secrets another one declares itself.
it('of the computers only a repo ties to the project, reads and names just the picked one', async () => {
  useAppStore.setState({
    repos: [
      localRepo,
      { ...localRepo, executionHostId: 'runtime:build-box' },
      { ...localRepo, executionHostId: 'runtime:staging' }
    ],
    projectHostSetups: [localSetup]
  })
  const { result } = renderHook(() => useProjectSecretsState(project, null, 'runtime:build-box'))
  expect(result.current.activeHostId).toBe('runtime:build-box')
  expect(result.current.bindingTargets.map(({ id }) => id)).toEqual(['local', 'runtime:build-box'])
  await waitFor(() => expect(answers).toHaveLength(1))
  expect(localReads).not.toHaveBeenCalled()
})
