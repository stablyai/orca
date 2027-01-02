import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import {
  openWorkspaceFile,
  openWslHostWorkspace,
  waitForWslHostWorkspace
} from './plugin-view-host-actions'

const UBUNTU = 'runtime:wsl%3AUbuntu'
const COPY = 'runtime:wsl%3ACopy'
const UBUNTU_ID = 'identity:wt2:runtime%3Awsl%253AUbuntu:i1'
const running = [
  { environmentId: 'wsl:Ubuntu', running: true },
  { environmentId: 'wsl:Copy', running: true }
]
const initialState = useAppStore.getInitialState()

// An exported and imported distro is a copy: same repo id, instance id and path on both hosts.
function row(hostId: typeof UBUNTU | typeof COPY) {
  return makeWorktree({
    id: 'r1::/home/u/app',
    repoId: 'r1',
    path: '/home/u/app',
    instanceId: 'i1',
    hostId,
    identity: { key: 'wt2:local:i1', executionHostId: 'local', instanceId: 'i1' }
  })
}

const folder = (folderPath: string, executionHostId?: typeof UBUNTU | typeof COPY | 'ssh:box') => ({
  id: 'f1',
  projectGroupId: 'g1',
  name: 'group',
  folderPath,
  executionHostId,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 1,
  lastActivityAt: 0,
  createdAt: 1,
  updatedAt: 1
})

// Every file that opened: with no main process here, some opens are taken back at once.
let opened: { server: string | null | undefined; path: string | undefined }[] = []
let stopWatching = () => {}
const openedOn = () => opened.splice(0).map(({ server }) => server)
const openedPaths = () => opened.splice(0).map(({ path }) => path)
const openFile = (worktreeId: string, wslHosts: typeof running | null = running) =>
  openWorkspaceFile({
    requestId: '1',
    kind: 'open-file',
    worktreeId,
    relativePath: 'a.txt',
    wslHosts
  })
const openWorkspace = (workspaceId: string, wslHosts: typeof running) =>
  openWslHostWorkspace({
    requestId: '1',
    kind: 'open-wsl-host-workspace',
    workspaceId,
    wslHosts
  })

describe("a plugin's open on a WSL host", () => {
  beforeEach(() => {
    opened = []
    stopWatching = useAppStore.subscribe((state, before) => {
      if (state.openFiles.length > before.openFiles.length) {
        const file = state.openFiles.at(-1)
        opened.push({ server: file?.runtimeEnvironmentId, path: file?.filePath })
      }
    })
    vi.stubGlobal('window', globalThis)
    useAppStore.setState({
      worktreesByRepo: { r1: [row(COPY), row(UBUNTU)] },
      activeWorktreeId: 'r1::/home/u/app',
      activeWorkspaceExecutionHostId: COPY
    })
  })
  afterEach(() => {
    stopWatching()
    useAppStore.setState(initialState, true)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('opens the file on the host the id names, not in its focused copy', async () => {
    await openFile(UBUNTU_ID)
    expect(openedOn()).toEqual(['wsl:Ubuntu'])
  })

  it('waits for a newly created WSL workspace to reach this window', async () => {
    useAppStore.setState({ worktreesByRepo: { r1: [row(COPY)] } })
    const listed = waitForWslHostWorkspace({
      requestId: '1',
      kind: 'wait-for-wsl-host-workspace',
      workspaceId: UBUNTU_ID,
      wslHosts: running,
      timeoutMs: 1_000
    })

    useAppStore.setState({ worktreesByRepo: { r1: [row(COPY), row(UBUNTU)] } })

    await expect(listed).resolves.toEqual({ requestId: '1', ok: true })
  })

  it('accepts a newly created WSL workspace that is already listed', async () => {
    await expect(
      waitForWslHostWorkspace({
        requestId: '1',
        kind: 'wait-for-wsl-host-workspace',
        workspaceId: UBUNTU_ID,
        wslHosts: running,
        timeoutMs: 1_000
      })
    ).resolves.toEqual({ requestId: '1', ok: true })
  })

  it('stops waiting when a newly created WSL workspace stays absent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    useAppStore.setState({ worktreesByRepo: { r1: [row(COPY)] } })
    const listed = waitForWslHostWorkspace({
      requestId: '1',
      kind: 'wait-for-wsl-host-workspace',
      workspaceId: UBUNTU_ID,
      wslHosts: running,
      timeoutMs: 1_000
    })

    await vi.runAllTimersAsync()

    await expect(listed).resolves.toEqual({
      requestId: '1',
      ok: false,
      code: 'workspace_not_found',
      message: `This window does not list ${UBUNTU_ID}.`
    })
  })

  it('cancels a catalog wait and removes its timer before a late workspace arrives', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    useAppStore.setState({ worktreesByRepo: { r1: [row(COPY)] } })
    const controller = new AbortController()
    const listed = waitForWslHostWorkspace(
      {
        requestId: 'cancelled',
        kind: 'wait-for-wsl-host-workspace',
        workspaceId: UBUNTU_ID,
        wslHosts: running,
        timeoutMs: 15_000
      },
      controller.signal
    )

    controller.abort()
    useAppStore.setState({ worktreesByRepo: { r1: [row(COPY), row(UBUNTU)] } })

    await expect(listed).resolves.toEqual({
      requestId: 'cancelled',
      ok: false,
      code: 'cancelled',
      message: 'The request was cancelled.'
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not hide a rejection unrelated to a workspace arriving late', async () => {
    await expect(
      waitForWslHostWorkspace({
        requestId: '1',
        kind: 'wait-for-wsl-host-workspace',
        workspaceId: UBUNTU_ID,
        wslHosts: [{ environmentId: 'wsl:Ubuntu', running: false }],
        timeoutMs: 1_000
      })
    ).resolves.toEqual({
      requestId: '1',
      ok: false,
      code: 'action_failed',
      message: 'That WSL host is not running; open the workspace in Orca to start it.'
    })
  })

  it('opens nothing for an id both copies have', async () => {
    expect(await openFile('identity:wt2:local:i1')).toMatchObject({ code: 'action_failed' })
    expect(await openFile('r1::/home/u/app')).toMatchObject({ code: 'action_failed' })
    expect(openedOn()).toEqual([])
  })

  it('opens nothing on a host main knows stopped, whatever this window still shows', async () => {
    const stopped = [{ environmentId: 'wsl:Ubuntu', running: false }]
    expect(await openFile(UBUNTU_ID, stopped)).toMatchObject({ code: 'action_failed' })
    expect(openWorkspace(UBUNTU_ID, stopped)).toMatchObject({ code: 'action_failed' })
    expect(openedOn()).toEqual([])
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(COPY)
  })

  it("opens a moved project's file on its host, never at the old path left on the desktop", async () => {
    const old = makeWorktree({
      id: 'r1::\\\\wsl.localhost\\Ubuntu\\home\\u\\app',
      repoId: 'r1',
      path: '\\\\wsl.localhost\\Ubuntu\\home\\u\\app',
      instanceId: 'i1',
      hostId: 'local',
      identity: { key: 'wt2:local:i1', executionHostId: 'local', instanceId: 'i1' }
    })
    useAppStore.setState({
      worktreesByRepo: { r1: [old, row(UBUNTU)] },
      wslMovedProjects: [
        { kind: 'repo', id: 'r1', displayName: 'app', path: old.path, distro: 'Ubuntu' }
      ]
    })
    await openFile('identity:wt2:local:i1')
    expect(openedOn()).toEqual(['wsl:Ubuntu'])
    useAppStore.setState({ worktreesByRepo: { r1: [old] } })
    expect(await openFile('identity:wt2:local:i1')).toMatchObject({ code: 'workspace_not_found' })
    expect(openedOn()).toEqual([])
  })

  it('opens a moved folder on its host, and refuses a folder id two hosts share', async () => {
    const old = folder('C:\\group')
    useAppStore.setState({
      folderWorkspaces: [old, folder('/home/u/group', UBUNTU)],
      runtimeEnvironments: [
        {
          id: 'wsl:Ubuntu',
          name: 'Ubuntu',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          preferredEndpointId: 'e',
          endpoints: [],
          orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
        }
      ],
      wslMovedProjects: [
        { kind: 'folder', id: 'f1', displayName: 'group', path: old.folderPath, distro: 'Ubuntu' }
      ]
    })
    await openFile('folder:f1')
    expect(openedOn()).toEqual(['wsl:Ubuntu'])
    // Another distro's copy is not where it moved, but the id that names the copy's host opens it.
    useAppStore.setState({ folderWorkspaces: [old, folder('/home/u/group', COPY)] })
    expect(await openFile('folder:f1')).toMatchObject({ code: 'workspace_not_found' })
    expect(openedOn()).toEqual([])
    await openFile('identity:wt2:runtime%3Awsl%253ACopy:folder%3Af1')
    expect(openedOn()).toEqual(['wsl:Copy'])
    expect(await openFile('identity:wt2:runtime%3Awsl%253AUbuntu:folder%3Af1')).toMatchObject({
      code: 'workspace_not_found'
    })
    // An SSH host's folder with the same id never moved.
    useAppStore.setState({ folderWorkspaces: [old, folder('/srv/group', 'ssh:box')] })
    await openFile('folder:f1')
    expect(openedPaths()).toEqual(['/srv/group/a.txt'])
    useAppStore.setState({
      folderWorkspaces: [folder('/srv/group', 'ssh:box'), folder('/home/u/group', UBUNTU)]
    })
    expect(await openFile('folder:f1')).toMatchObject({ code: 'action_failed' })
    useAppStore.setState({
      folderWorkspaces: [folder('/home/u/group', COPY), folder('/home/u/group', UBUNTU)]
    })
    expect(await openFile('folder:f1')).toMatchObject({ code: 'action_failed' })
    expect(openedOn()).toEqual([])
  })

  it("opens the agent's home on the host the id names, not its copy, and never as the user", () => {
    // Listed under a host, a bot is stamped with it.
    const home = [makeBot({ folderWorkspaceId: 'f1' })]
    setBotHostListing({
      hosts: [
        { hostId: COPY, state: 'live' },
        { hostId: UBUNTU, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots(home, undefined, COPY)
    publishBots(home, undefined, UBUNTU)
    useAppStore.setState({
      folderWorkspaces: [folder('/home/u/group', COPY), folder('/home/u/group', UBUNTU)]
    })
    const opens: { host: string | null; automatic: boolean }[] = []
    const stop = useAppStore.subscribe(({ activeWorkspaceExecutionHostId: host }, before) => {
      if (host !== before.activeWorkspaceExecutionHostId) {
        opens.push({ host, automatic: isAutomaticWorkspaceOpen() })
      }
    })
    const reply = openWorkspace('identity:wt2:runtime%3Awsl%253AUbuntu:folder%3Af1', [
      { environmentId: 'wsl:Ubuntu', running: true },
      { environmentId: 'wsl:Copy', running: false }
    ])
    stop()
    setBotHostListing({ hosts: [], updateNeeded: [] })
    expect(reply).toMatchObject({ ok: true })
    expect(opens).toEqual([{ host: UBUNTU, automatic: true }])
  })

  it("is not the user's own open, which would wake a host that stops meanwhile", () => {
    const automatic: boolean[] = []
    const stop = useAppStore.subscribe((state, before) => {
      if (state.activeWorkspaceExecutionHostId !== before.activeWorkspaceExecutionHostId) {
        automatic.push(isAutomaticWorkspaceOpen())
      }
    })
    openWorkspace(UBUNTU_ID, running)
    stop()
    expect(automatic).toEqual([true])
  })

  it("refuses a host-naming id of a server that is not one of this computer's WSL hosts", async () => {
    expect(await openFile(UBUNTU_ID, [])).toMatchObject({ code: 'workspace_not_found' })
  })
})
