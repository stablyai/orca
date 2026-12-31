import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hydrateStartupSessionStores } from '@/app-shell/startup/startup-session-stores'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installFocusedHostGestureWake } from '@/runtime/rpc/calls/focused-host-gesture-wake'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { useAppStore } from '@/store/index'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AppState } from '@/store/types'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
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
let terminalsGone = true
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
          return {
            id: '1',
            ok: false,
            error: {
              code: RUNTIME_IDLE_STOPPED_ERROR_CODE,
              message: 'stopped',
              data: { terminalsGone }
            },
            _meta: { runtimeId: null }
          }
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

it('replays same-ID workspace visits on their own hosts', () => {
  const paired = row('restored')
  const local = makeWorktree({ ...paired, hostId: 'local' })
  const state = useAppStore.getState()
  useAppStore.setState({ worktreesByRepo: { repo: [...state.worktreesByRepo.repo, local] } })

  activateAndRevealWorktree(paired.id, { executionHostId: 'local' })
  activateAndRevealWorktree(paired.id, { executionHostId: hostId })
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(hostId)

  state.goBackWorktree()
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe('local')
  state.goForwardWorktree()
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(hostId)

  state.goBackWorktree()
  useAppStore.setState({ worktreesByRepo: { repo: [local] } })
  state.goForwardWorktree()
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe('local')
  expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(0)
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
  const ptyId = toRemoteRuntimePtyId('term_1', 'wsl:qarun')
  useAppStore.setState({
    tabsByWorktree: {
      'repo::/restored': ['first', 'second', 'next'].map((id) =>
        makeTab({ id, worktreeId: 'repo::/restored' })
      )
    },
    // One slept tab, and one whose terminal still counts as live.
    terminalLayoutsByTabId: {
      first: { root: null, activeLeafId: null, expandedLeafId: null, ptyIdsByLeafId: { a: ptyId } }
    },
    ptyIdsByTabId: { second: [ptyId] }
  })
  const openTabs = (): string[] =>
    (useAppStore.getState().tabsByWorktree['repo::/restored'] ?? []).map((tab) => tab.id)

  sent.length = 0
  closeTerminalTab('first', { reason: 'user' })
  await vi.waitFor(() => expect(openTabs()).toEqual(['second', 'next']))
  expect(sent.map((request) => request.method)).toContain('status.get')
  expect(sent.filter((request) => request.wake)).toEqual([])
  expect(await wakes()).toBe(false)
  inputListeners.get('keydown')?.({ isTrusted: true, repeat: true })
  expect(await wakes()).toBe(false)
  inputListeners.get('keydown')?.({ isTrusted: true })
  expect(await wakes()).toBe(true)

  // A click made while the host is still being asked is newer than the close.
  closeTerminalTab('second', { reason: 'user' })
  inputListeners.get('pointerdown')?.({ isTrusted: true })
  await vi.waitFor(() => expect(openTabs()).toEqual(['next']))
  expect(await wakes()).toBe(true)

  // A host that stopped without proving its programs ended: ask before one is lost.
  terminalsGone = false
  useAppStore.setState({ ptyIdsByTabId: { next: [ptyId] } })
  closeTerminalTab('next', { reason: 'user' })
  await vi.waitFor(() =>
    expect(
      useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm
    ).not.toBeNull()
  )
  expect(openTabs()).toEqual(['next'])

  // A host that is no WSL host keeps counting the click.
  useAppStore.setState({ activeWorktreeId: null, runtimeEnvironments: [] })
  useAppStore.setState({ runtimeEnvironmentCatalogHydrated: false })
  switchByOrca('other')
  expect(await wakes()).toBe(true)
})
