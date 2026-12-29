import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { openWorkspaceFile, openWslHostWorkspace } from './plugin-view-host-actions'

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

const openedOn = () => useAppStore.getState().openFiles.map((file) => file.runtimeEnvironmentId)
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
    vi.stubGlobal('window', globalThis)
    useAppStore.setState({
      worktreesByRepo: { r1: [row(COPY), row(UBUNTU)] },
      activeWorktreeId: 'r1::/home/u/app',
      activeWorkspaceExecutionHostId: COPY
    })
  })
  afterEach(() => {
    useAppStore.setState(initialState, true)
    vi.unstubAllGlobals()
  })

  it('opens the file on the host the id names, not in its focused copy', async () => {
    await openFile(UBUNTU_ID)
    expect(openedOn()).toEqual(['wsl:Ubuntu'])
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
