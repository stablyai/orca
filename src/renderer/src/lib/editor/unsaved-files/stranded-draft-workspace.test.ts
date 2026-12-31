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
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { isServerOff, strandedDraftWorkspace } from './stranded-draft-workspace'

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

it('counts a WSL host nobody will connect as off while WSL hosts are turned off', () => {
  const switchWslHosts = (experimentalWslHosts: boolean) =>
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home'), experimentalWslHosts }
    })
  const status = (state: WslHostStatus['state']) =>
    useAppStore.setState({
      wslHostStatuses: {
        server: { environmentId: 'server', distro: 'Ubuntu', state, detail: null }
      }
    })
  const off = () => isServerOff(useAppStore.getState(), 'server')
  useAppStore.setState({
    runtimeEnvironments: [
      {
        ...runtimeEnvironment('server', 'r1', 1),
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
      }
    ]
  })

  switchWslHosts(true)
  expect(off()).toBe(false)
  switchWslHosts(false)
  expect(off()).toBe(true)
  status('closed')
  expect(off()).toBe(true)
  status('connecting')
  expect(off()).toBe(false)
})
