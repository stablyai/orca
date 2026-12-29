import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hydrateStartupSessionStores } from '@/app-shell/startup/startup-session-stores'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installFocusedHostGestureWake } from '@/runtime/rpc/calls/focused-host-gesture-wake'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AppState } from '@/store/types'
import { registerWslHostIpcBridge } from './wsl-host-ipc-bridge'

vi.mock('@/runtime/hosts/wsl/use-wsl-hosts-enabled', () => ({ selectWslHostsConnect: () => true }))

const hostId = 'runtime:wsl%3Aqarun'
const row = (name: string) => ({
  id: `repo::/${name}`,
  repoId: 'repo',
  hostId,
  path: `/${name}`,
  displayName: name,
  branch: name,
  linkedIssue: null
})
type InputStub = { isTrusted: boolean; repeat?: boolean }
const reports: { environmentId: string | null; automatic?: boolean }[] = []
const unsubs: (() => void)[] = []
const inputListeners = new Map<string, (event: InputStub) => void>()
const sent: { method: string; wake?: boolean }[] = []

beforeEach(() => {
  reports.length = 0
  sent.length = 0
  vi.stubGlobal('window', {
    dispatchEvent: () => true,
    addEventListener: (type: string, listener: (event: InputStub) => void) =>
      inputListeners.set(type, listener),
    removeEventListener: () => {},
    api: {
      runtimeEnvironments: {
        call: async (request: (typeof sent)[number]) => {
          sent.push(request)
          throw new Error('stopped')
        },
        wslHosts: {
          onStatusChanged: () => () => {},
          getStatuses: async () => [],
          setVisibleWork: async () => {},
          focusHost: async (report: (typeof reports)[number]) => void reports.push(report)
        }
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opens under test read only these fields of the rows.
  useAppStore.setState({
    activeView: 'terminal',
    workspaceSessionReady: true,
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', executionHostId: hostId }],
    worktreesByRepo: { repo: [row('restored'), row('other')] },
    runtimeEnvironments: [{ id: 'wsl:qarun', orcadDeployment: { kind: 'wsl' } }],
    fetchPRForBranch: async () => null
  } as unknown as Partial<AppState>)
  registerWslHostIpcBridge(unsubs)
})

afterEach(() => {
  unsubs.splice(0).forEach((unsub) => unsub())
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function restore(): void {
  const nothing = (): void => {}
  hydrateStartupSessionStores(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration calls only these actions.
    {
      hydrateWorkspaceSession: () =>
        useAppStore.setState({
          activeRepoId: 'repo',
          activeWorktreeId: 'repo::/restored',
          activeWorkspaceExecutionHostId: hostId
        }),
      hydrateTabsSession: nothing,
      hydrateEditorSession: nothing,
      hydrateBrowserSession: nothing
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration passes the session through and reads only these fields.
    { session: { tabsByWorktree: {} }, hydratedMainOwnedSessionsByHost: {} } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration only starts the streams.
    { startHydratedWorkspaceLayoutStreams: nothing } as never
  )
}

it('reports a restored workspace as automatic until the user picks it', () => {
  restore()
  expect(reports).toEqual([{ environmentId: 'wsl:qarun', automatic: true }])

  activateAndRevealWorktree('repo::/restored', { executionHostId: hostId })
  activateAndRevealWorktree('repo::/restored', { executionHostId: hostId })
  expect(reports.slice(1)).toEqual([{ environmentId: 'wsl:qarun', automatic: false }])
})

it("reports a deletion's successor as automatic, and an unmarked open as the user's", () => {
  activateAndRevealWorktree('repo::/restored', { executionHostId: hostId })
  expect(reports).toEqual([{ environmentId: 'wsl:qarun', automatic: false }])

  const target = { id: 'repo::/restored', hostId } as const
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the successor pick reads only isDeleting.
    deleteStateByWorktreeId: {
      'repo::/restored': { isDeleting: true, error: null, canForceDelete: false, hostId }
    } as never
  })
  leaveActiveWorktreeBeingDeleted([target])
  expect(useAppStore.getState().activeWorktreeId).toBe('repo::/other')
  expect(reports.slice(1)).toEqual([{ environmentId: 'wsl:qarun', automatic: true }])
})

it("counts no click made before Orca's own switch as one on the stopped host it lands on", async () => {
  vi.stubGlobal('navigator', { userAgent: 'test', userActivation: { isActive: true } })
  unsubs.push(installFocusedHostGestureWake())
  const wakes = async (): Promise<boolean> => {
    sent.length = 0
    await callRuntimeRpc(
      { kind: 'environment', environmentId: 'wsl:qarun' },
      'status.get',
      {}
    ).catch(() => {})
    expect(sent.length).toBeGreaterThan(0)
    return sent.some((request) => request.wake === true)
  }
  const switchByOrca = (name: string): void =>
    void runAsAutomaticWorkspaceOpen(() =>
      useAppStore.getState().setActiveWorktree(`repo::/${name}`, hostId)
    )

  switchByOrca('other')
  expect(await wakes()).toBe(false)
  inputListeners.get('pointerdown')?.({ isTrusted: true })
  expect(await wakes()).toBe(true)

  useAppStore.getState().setActiveWorktree(null)
  switchByOrca('other')
  switchByOrca('restored')
  expect(await wakes()).toBe(false)
  activateAndRevealWorktree('repo::/restored', { executionHostId: hostId })
  expect(await wakes()).toBe(true)

  // Closing a tab is no wish to start the next one, however long its key is held.
  useAppStore.setState({
    tabsByWorktree: {
      'repo::/restored': [
        makeTab({ id: 'closed', worktreeId: 'repo::/restored' }),
        makeTab({ id: 'next', worktreeId: 'repo::/restored' })
      ]
    }
  })
  closeTerminalTab('closed', { reason: 'user', skipRunningProcessConfirm: true })
  expect(await wakes()).toBe(false)
  inputListeners.get('keydown')?.({ isTrusted: true, repeat: true })
  expect(await wakes()).toBe(false)
  inputListeners.get('keydown')?.({ isTrusted: true })
  expect(await wakes()).toBe(true)

  // A host that is no WSL host keeps counting the click.
  useAppStore.setState({ activeWorktreeId: null, runtimeEnvironments: [] })
  useAppStore.setState({ runtimeEnvironmentCatalogHydrated: false })
  switchByOrca('other')
  expect(await wakes()).toBe(true)
})
