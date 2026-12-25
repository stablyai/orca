import { afterEach, expect, it, vi } from 'vitest'
import { noteUserWorkspaceOpen } from '@/lib/workspace/activation/workspace-switch-user-act'
import { useAppStore } from '@/store/index'
import { registerWslHostIpcBridge } from './wsl-host-ipc-bridge'

vi.mock('@/runtime/hosts/wsl/use-wsl-hosts-enabled', () => ({ selectWslHostsConnect: () => true }))
vi.mock('../../../lib/workspace/ownership/workspace-row-owner-host', () => ({
  workspaceOwnerHostId: () => 'runtime:wsl%3Aqarun'
}))
vi.mock(
  '../../../../../shared/remote-runtime/host-catalog/runtime-environments',
  async (original) => ({
    ...(await original<object>()),
    isWslHostRuntimeEnvironment: () => true
  })
)

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it("reports the user's own pick of a WSL workspace, and a launch restore as none", async () => {
  const reports: unknown[] = []
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        wslHosts: {
          onStatusChanged: () => () => {},
          getStatuses: async () => [],
          setVisibleWork: async () => {},
          focusHost: async (report: unknown) => void reports.push(report)
        }
      }
    }
  })
  useAppStore.setState({
    activeWorktreeId: 'repo::/restored',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only the id of a WSL host.
    runtimeEnvironments: [{ id: 'wsl:qarun' }] as never
  })
  const unsubs: (() => void)[] = []
  registerWslHostIpcBridge(unsubs)
  await vi.waitFor(() => expect(reports).toEqual([{ environmentId: 'wsl:qarun', byUser: false }]))

  // An activation notes the pick only after it set the workspace.
  useAppStore.setState({ activeWorktreeId: 'repo::/picked' })
  noteUserWorkspaceOpen('repo::/picked', 'user-open')
  await vi.waitFor(() =>
    expect(reports.slice(1)).toEqual([{ environmentId: 'wsl:qarun', byUser: true }])
  )
  unsubs.forEach((unsub) => unsub())
})
