// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useProjectSecretsState } from '@/components/settings/repository/project/use-project-secrets-state'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { AppState } from '@/store/types'
import { QuiboSecretsComputer } from './quibo-secrets-computer'

const setSecretBinding = vi.fn(async () => ({}))
const call = vi.fn(async (_request: { selector: string; method: string }) => ({
  ok: true,
  result: {
    bindings: [],
    binding: {},
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2
  }
}))
Object.assign(window, {
  api: {
    ...window.api,
    projects: { listSecretBindings: async () => [], setSecretBinding },
    runtimeEnvironments: { call }
  }
})

const project: Project = {
  id: 'p',
  displayName: 'shop',
  badgeColor: '#000',
  sourceRepoIds: [],
  createdAt: 0,
  updatedAt: 0
}
const setup = (hostId: ExecutionHostId): ProjectHostSetup => ({
  id: hostId,
  projectId: 'p',
  hostId,
  repoId: 'r',
  path: '/shop',
  displayName: 'shop',
  setupState: 'ready',
  setupMethod: 'legacy-repo',
  createdAt: 0,
  updatedAt: 0
})
const setups = [setup('local'), setup('runtime:mini')]
const value = { projectId: 'p', name: 'KEY', kind: 'host-vault' as const, literalValue: 'invented' }

function named(name: string): Partial<AppState> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields
  return { runtimeEnvironments: [{ id: 'mini', name }] } as unknown as Partial<AppState>
}

afterEach(cleanup)

it('saves to the computer of the repository until another one is chosen', async () => {
  useAppStore.setState({ projectHostSetups: setups, ...named('mini') })
  const { result } = renderHook(() => useProjectSecretsState(project, null), {
    wrapper: ({ children }) => (
      <QuiboSecretsComputer hostId="runtime:mini" setups={setups}>
        {children}
      </QuiboSecretsComputer>
    )
  })
  expect(result.current.activeHostLabel).toBe('mini')
  await act(() => result.current.saveBinding(value))
  expect(call).toHaveBeenCalledWith(
    expect.objectContaining({ selector: 'mini', method: 'project.setSecretBinding' })
  )
  expect(setSecretBinding).not.toHaveBeenCalled()

  act(() => useAppStore.setState(named('mini-renamed')))
  expect(result.current.activeHostLabel).toBe('mini-renamed')

  act(() => result.current.switchHost('local'))
  await act(() => result.current.saveBinding(value))
  expect(setSecretBinding).toHaveBeenCalledWith(value)
  expect(useAppStore.getState().projectHostSetups).toBe(setups)
})
