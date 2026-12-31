import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'

it('keeps inherited Infisical credentials out of scoped workspace terminals', async () => {
  let enabled = true
  let executionHostId = 'local'
  const store = {
    getRepo: () => undefined,
    getFolderWorkspace: (id: string) =>
      id === 'sample'
        ? { id, folderPath: process.cwd(), projectId: 'project', executionHostId }
        : undefined,
    getProjects: () => [
      {
        id: 'project',
        config: {
          envVars: { PROJECT_ONLY: 'synthetic' },
          secretConnectors: {
            infisical: { enabled, infisicalProjectId: 'sample', environment: 'dev', path: '/' }
          }
        }
      }
    ],
    getProjectHostSetups: () => [{ repoId: 'repo', hostId: 'local', projectId: 'project' }]
  }
  const inherited = {
    INFISICAL_TOKEN: 'synthetic',
    INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: 'synthetic',
    KEEP: 'value'
  }
  async function launch(worktreeId: string) {
    return assemble({
      args: { cols: 80, rows: 24, worktreeId },
      env: { ...inherited },
      launchCommand: undefined,
      store
    })
  }
  for (const id of [
    'folder:sample',
    personWorkspaceKey({ folderWorkspaceId: 'sample', botId: 'bot', accountId: 'person' }),
    'worktree:repo::/checkout'
  ]) {
    const { env, spawnOptions } = await launch(id)
    expect(env).not.toHaveProperty('INFISICAL_TOKEN')
    expect(env).not.toHaveProperty('INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN')
    expect(env).not.toHaveProperty('PROJECT_ONLY')
    expect(env).toMatchObject({ KEEP: 'value' })
    expect(spawnOptions.envToDelete).toContain('INFISICAL_TOKEN')
    expect(spawnOptions.envToDelete).toContain('INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN')
  }
  enabled = false
  expect((await launch('folder:sample')).env).toMatchObject(inherited)
  enabled = true
  executionHostId = 'runtime:other'
  expect((await launch('folder:sample')).env).toMatchObject(inherited)
})

const assemble = (overrides: Partial<Parameters<typeof assemblePtySpawnLaunchOptions>[0]> = {}) =>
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
    claudeAuth: null,
    ...overrides
  })

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(() => {
  // A root CI container may export these; the gate must be tested apart from the runner's env.
  vi.stubEnv('IS_SANDBOX', '')
  vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', '')
})

afterEach(() => {
  stubPlatform(originalPlatform)
  setAgentFullAccessPolicy(() => false)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([
  [FLOATING_TERMINAL_WORKTREE_ID, true, false],
  ['repo::/worktree', true, true],
  ['folder:/workspace', true, true],
  ['repo::/worktree', false, false]
])(
  'isolates shell history for %s with the setting %s: %s',
  async (worktreeId, setting, expected) => {
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, worktreeId },
      launchCommand: undefined,
      historyIsolationEnabled: setting
    })
    expect(spawnOptions.historyIsolationEnabled).toBe(expected)
  }
)

describe('a team that blocks full access', () => {
  it('starts no agent with it, even when the rule arrives while the launch is prepared', async () => {
    let blocked = false
    setAgentFullAccessPolicy(() => blocked)
    const launch = assemble()
    const goose = assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose',
      env: { GOOSE_MODE: 'auto', KEEP: '1' }
    })
    blocked = true
    expect((await launch).spawnOptions.command).toBe('claude')
    const { env, spawnOptions } = await goose
    expect(env).toMatchObject({ KEEP: '1' })
    expect(env).not.toHaveProperty('GOOSE_MODE')
    expect(spawnOptions.env).toBe(env)
  })

  it.each([
    ['auto', true],
    ['approve', false]
  ])('drops an inherited GOOSE_MODE=%s: %s', async (mode, dropped) => {
    vi.stubEnv('GOOSE_MODE', mode)
    setAgentFullAccessPolicy(() => true)
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose'
    })
    expect(spawnOptions.envToDelete?.includes('GOOSE_MODE')).toBe(dropped)
  })
})
