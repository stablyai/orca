import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'

const assemble = () =>
  assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, launchAgent: 'claude' },
    env: {},
    envToDelete: [],
    launchCommand: 'claude --dangerously-skip-permissions',
    cwd: undefined,
    isDaemonHostSpawn: true,
    preAdoptedStablePane: false,
    isNewSession: true,
    codexRuntime: 'host',
    expectedWslDistro: null,
    requestedAgentTeamsPath: undefined,
    selectedCodexHomePath: null,
    shellOverride: undefined,
    paneKey: null,
    sessionId: undefined,
    spawnIntent: undefined,
    store: undefined,
    claudeAuth: null
  })

beforeEach(() => {
  // A root CI container may export these; the gate must be tested apart from the runner's env.
  vi.stubEnv('IS_SANDBOX', '')
  vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', '')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

// Claude exits as root on its bypass switch; the host that spawns the shell owns that uid.
describe.skipIf(process.platform === 'win32')('root-host Claude spawn', () => {
  it('spawns without the switch and with a pane notice only when this host runs as root', async () => {
    vi.spyOn(process, 'getuid').mockReturnValue(0)
    const root = await assemble()
    expect(root.spawnOptions.command).toBe('claude')
    expect(root.spawnOptions.startupNotice).toContain('[orca]')
    vi.spyOn(process, 'getuid').mockReturnValue(1000)
    const user = await assemble()
    expect(user.spawnOptions.command).toBe('claude --dangerously-skip-permissions')
    expect(user.spawnOptions.startupNotice).toBeUndefined()
  })
})

const FOLDER_ID = '7f3c1e2a-5b6d-4c8e-9a0f-1b2c3d4e5f60'

async function workspaceRootFor(
  worktreeId: string | undefined,
  overrides: { connectionId?: string; launchCommand?: string } = {}
): Promise<string | undefined> {
  const { spawnOptions } = await assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, worktreeId, connectionId: overrides.connectionId },
    env: {},
    envToDelete: [],
    launchCommand: 'launchCommand' in overrides ? overrides.launchCommand : 'claude',
    cwd: '/',
    isDaemonHostSpawn: true,
    preAdoptedStablePane: false,
    isNewSession: true,
    codexRuntime: 'host',
    expectedWslDistro: null,
    requestedAgentTeamsPath: undefined,
    selectedCodexHomePath: null,
    shellOverride: undefined,
    paneKey: undefined,
    sessionId: undefined,
    spawnIntent: undefined,
    historyIsolationEnabled: true,
    store: {
      getFolderWorkspace: (id) => (id === FOLDER_ID ? { folderPath: '/' } : undefined)
    },
    claudeAuth: null
  })
  return spawnOptions.workspaceRoot
}

describe('assemblePtySpawnLaunchOptions workspace root', () => {
  it('resolves a folder workspace root from the stored folder path', async () => {
    expect(await workspaceRootFor(`folder:${FOLDER_ID}`)).toBe('/')
  })

  it('resolves a git workspace root from its worktree id', async () => {
    expect(await workspaceRootFor('repo-1::/')).toBe('/')
  })

  it('leaves the root unset for an unknown folder, a floating terminal or no workspace', async () => {
    expect(await workspaceRootFor('folder:unknown')).toBeUndefined()
    expect(await workspaceRootFor('global-floating-terminal')).toBeUndefined()
    expect(await workspaceRootFor(undefined)).toBeUndefined()
  })

  it('leaves the root unset for a plain shell or a remote spawn', async () => {
    expect(await workspaceRootFor(`folder:${FOLDER_ID}`, { launchCommand: undefined })).toBe(
      undefined
    )
    expect(await workspaceRootFor(`folder:${FOLDER_ID}`, { connectionId: 'ssh-1' })).toBe(undefined)
  })
})
