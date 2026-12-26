import { afterEach, expect, it } from 'vitest'
import {
  runtimeEnvironment,
  runtimeStatusEntry
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import {
  claimHostCatalogFence,
  withHostCatalogIdentity
} from '@/store/host-catalog/host-catalog-fence'
import { useAppStore } from '@/store/index'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { strandedDraftWorkspace } from './stranded-draft-workspace'

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

const serverListsProjects = () =>
  useAppStore.setState(({ repoCatalogByHost }) => ({
    repoCatalogByHost: withHostCatalogIdentity(
      repoCatalogByHost,
      'runtime:server',
      claimHostCatalogFence(useAppStore.getState, 'repos', {
        kind: 'environment',
        environmentId: 'server'
      })
    )
  }))
const placeOfMovedText = () => strandedDraftWorkspace(useAppStore.getState(), 'moved::/moved', {})

it('opens the text of a missing project elsewhere only after the paired servers listed theirs', () => {
  // At startup, before the list of paired servers is read.
  useAppStore.setState({ startupLocalProjectsRead: true, activeWorktreeId: 'here::/main' })
  expect(placeOfMovedText()).toBe('wait')

  useAppStore.setState({
    runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', false)]])
  })
  serverListsProjects()
  advanceRuntimeEnvironmentConnectionGeneration('server')
  // That list is from before the server connected again.
  expect(placeOfMovedText()).toBe('wait')

  serverListsProjects()
  expect(placeOfMovedText()).toBe('active')
})
