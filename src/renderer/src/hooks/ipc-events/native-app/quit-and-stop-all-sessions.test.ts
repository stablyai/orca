// Quit Completely force-closes tabs as the user; sent to a paired server, that kills its agents (#38135).
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

import { useAppStore } from '@/store/index'
import { stopAllSessionsThenQuit } from './quit-and-stop-all-sessions'

const LOCAL = 'local-repo::/work/app'
const SSH = 'ssh-repo::/srv/app'
const LOCAL_FOLDER = 'folder:local-notes'
const UNLISTED = 'gone-repo::/work/gone'
const SERVER = 'server-repo::/home/me/app'
const SERVER_FOLDER = 'folder:server-notes'
const WSL_SERVER = 'wsl-repo::/home/me/wsl-app'
const TWIN = 'twin-repo::/work/twin'
// Two servers reach the same SSH host.
const PROXIED_SSH = 'proxied-repo::/srv/proxied'

afterEach(() => vi.unstubAllGlobals())

const twinHosts = ['local', 'runtime:env-server']
// Which workspace, and whose copy of it, is selected must not change what closes.
const selections = [
  { active: 'a server workspace', activeWorktreeId: SERVER, host: null, twinHosts, twinKills: [] },
  {
    active: "a server's twin",
    activeWorktreeId: TWIN,
    host: 'runtime:env-server',
    twinHosts,
    twinKills: []
  },
  {
    active: "an unreachable server's twin",
    activeWorktreeId: TWIN,
    host: 'runtime:env-server',
    twinHosts: ['local'],
    twinKills: []
  },
  {
    active: "this computer's twin",
    activeWorktreeId: TWIN,
    host: 'local',
    twinHosts,
    twinKills: ['pty-twin', 'ssh:devbox@@pty-2']
  }
] as const

it.each(selections)("stops only this computer's terminals from $active", async (selected) => {
  // Tab id -> its workspace and the PTYs of its panes.
  const tabs: Record<string, { workspace: string; ptyIds: string[]; host?: string }> = {
    local: { workspace: LOCAL, ptyIds: ['pty-local'] },
    'local-unloaded': { workspace: LOCAL, ptyIds: [], host: 'local' },
    ssh: { workspace: SSH, ptyIds: ['ssh:devbox@@pty-1'] },
    'ssh-legacy': { workspace: SSH, ptyIds: ['pty-legacy-ssh'] },
    'local-folder': { workspace: LOCAL_FOLDER, ptyIds: ['pty-folder'] },
    unlisted: { workspace: UNLISTED, ptyIds: ['pty-unlisted'] },
    server: { workspace: SERVER, ptyIds: ['remote:env-server@@term-1'] },
    'server-unloaded': { workspace: SERVER, ptyIds: [] },
    'server-folder': { workspace: SERVER_FOLDER, ptyIds: [] },
    'wsl-server': { workspace: WSL_SERVER, ptyIds: ['remote:env-wsl@@term-1'] },
    'wsl-server-unloaded': { workspace: WSL_SERVER, ptyIds: [] },
    'split-with-server-pane': { workspace: LOCAL, ptyIds: ['pty-split', 'remote:env-server@@t2'] },
    'pending-on-server': { workspace: LOCAL, ptyIds: [], host: 'runtime:env-server' },
    'twin-local': { workspace: TWIN, ptyIds: ['pty-twin'], host: 'local' },
    'twin-local-unloaded': { workspace: TWIN, ptyIds: [], host: 'local' },
    'twin-ssh': { workspace: TWIN, ptyIds: ['ssh:devbox@@pty-2'] },
    'twin-server': { workspace: TWIN, ptyIds: ['remote:env-server@@t3'] },
    'twin-pending-on-server': { workspace: TWIN, ptyIds: [], host: 'runtime:env-server' },
    'twin-unproven': { workspace: TWIN, ptyIds: [] },
    'proxied-ssh': { workspace: PROXIED_SSH, ptyIds: ['ssh:devbox@@pty-3'] }
  }
  const byWorkspace = <T>(row: (id: string, tab: (typeof tabs)[string]) => T) => {
    const rows: Record<string, T[]> = {}
    for (const [id, tab] of Object.entries(tabs)) {
      ;(rows[tab.workspace] ??= []).push(row(id, tab))
    }
    return rows
  }
  const worktree = (id: string, hostId: string) => ({ id, repoId: id.split('::')[0], hostId })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial rows; ownership and closing read only these fields.
  useAppStore.setState({
    workspaceSessionReady: true,
    terminalStartupRestorationReady: true,
    hydrationSucceeded: true,
    activeWorktreeId: selected.activeWorktreeId,
    activeWorkspaceExecutionHostId: selected.host,
    repos: [
      { id: 'local-repo', executionHostId: 'local' },
      { id: 'ssh-repo', connectionId: 'devbox' },
      { id: 'server-repo', executionHostId: 'runtime:env-server' },
      { id: 'wsl-repo', executionHostId: 'runtime:env-wsl' }
    ],
    worktreesByRepo: {
      'local-repo': [worktree(LOCAL, 'local')],
      'ssh-repo': [worktree(SSH, 'ssh:devbox')],
      'server-repo': [worktree(SERVER, 'runtime:env-server')],
      'wsl-repo': [worktree(WSL_SERVER, 'runtime:env-wsl')],
      'twin-repo': selected.twinHosts.map((hostId) => worktree(TWIN, hostId)),
      'proxied-repo': ['env-server', 'env-wsl'].map((runtimeOwnerEnvironmentId) => ({
        ...worktree(PROXIED_SSH, 'ssh:devbox'),
        runtimeOwnerEnvironmentId
      }))
    },
    folderWorkspaces: [
      { id: 'local-notes', projectGroupId: 'g', executionHostId: 'local' },
      { id: 'server-notes', projectGroupId: 'g', executionHostId: 'runtime:env-server' }
    ],
    runtimeEnvironments: [
      { id: 'env-server' },
      {
        id: 'env-wsl',
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 4101, remotePort: 4100 }
      }
    ],
    runtimeEnvironmentCatalogHydrated: true,
    tabsByWorktree: byWorkspace((id, tab) => ({
      id,
      worktreeId: tab.workspace,
      ptyId: tab.ptyIds[0] ?? null
    })),
    unifiedTabsByWorktree: byWorkspace((id, tab) => ({
      id: `unified-${id}`,
      entityId: id,
      worktreeId: tab.workspace,
      contentType: 'terminal',
      executionHostId: tab.host
    })),
    ptyIdsByTabId: Object.fromEntries(Object.entries(tabs).map(([id, tab]) => [id, tab.ptyIds]))
  } as unknown as Partial<AppState>)

  const serverCall = vi.fn().mockResolvedValue({ ok: true, result: {} })
  const killPty = vi.fn().mockResolvedValue(undefined)
  const quit = vi.fn().mockResolvedValue(true)
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('window', {
    setTimeout,
    clearTimeout,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    api: {
      runtime: { call: async () => ({ ok: true, result: {} }) },
      pty: {
        kill: killPty,
        management: { killAll: async () => ({ killedCount: 0, remainingCount: 0 }) }
      },
      runtimeEnvironments: { call: serverCall },
      ui: { quitAfterStoppingAllSessions: quit }
    }
  })

  await stopAllSessionsThenQuit()

  expect(serverCall).not.toHaveBeenCalled()
  const left = Object.values(useAppStore.getState().tabsByWorktree).flat()
  expect(left.map((tab) => tab.id).toSorted()).toEqual([
    'pending-on-server',
    'proxied-ssh',
    'server',
    'server-folder',
    'server-unloaded',
    'split-with-server-pane',
    'twin-pending-on-server',
    'twin-server',
    'twin-unproven',
    'wsl-server',
    'wsl-server-unloaded'
  ])
  const killed = ['pty-folder', 'pty-legacy-ssh', 'pty-local', 'ssh:devbox@@pty-1']
  expect(killPty.mock.calls.flat().toSorted()).toEqual(
    [...killed, ...selected.twinKills].toSorted()
  )
  expect(quit).toHaveBeenCalledTimes(1)
})
