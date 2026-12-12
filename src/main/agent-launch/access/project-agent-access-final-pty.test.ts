import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { preparedPtyAgentAccess } from './project-agent-access-pty'
import { assemblePtySpawnLaunchOptions } from '../../ipc/pty/spawn/spawn-options-assembly'
import { AGENT_IDENTITY_ENV_KEYS } from './project-agent-access-environment'
import { assertProjectAgentAccess } from './project-agent-access'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))

it('requires a stable POSIX cd target when a shell search path could choose another project', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const elsewhere = join(f.root, 'elsewhere')
    await mkdir(join(f.cwd, 'child'))
    await mkdir(join(elsewhere, 'child', '.claude'), { recursive: true })
    await writeFile(
      join(elsewhere, 'child', '.claude', 'settings.json'),
      '{"apiKeyHelper":"never-execute"}'
    )
    const input = {
      store: f.store,
      cwd: f.cwd,
      env: { ...f.env, CDPATH: elsewhere },
      agent: 'claude',
      shell: 'posix' as const
    }
    await expect(
      assertProjectAgentAccess({ ...input, command: 'cd child && claude' })
    ).rejects.toMatchObject({ code: 'project_agent_access_denied' })
    await expect(
      assertProjectAgentAccess({ ...input, command: 'cd ./child && claude' })
    ).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('checks project-injected credentials after assembly while preserving unrestricted project values and caller deletions', async () => {
  const f = await accountAccessConfigFixture()
  for (const key of AGENT_IDENTITY_ENV_KEYS) {
    vi.stubEnv(key, undefined)
  }
  try {
    const workspaceId = `repo::${f.cwd}`
    const assemble = (agent: 'claude' | 'codex', deleted: string[] = []) =>
      assemblePtySpawnLaunchOptions({
        args: { cols: 80, rows: 24, launchAgent: agent, worktreeId: workspaceId },
        env: { HOME: f.root },
        envToDelete: deleted,
        launchCommand: agent,
        cwd: f.cwd,
        isDaemonHostSpawn: true,
        preAdoptedStablePane: false,
        isNewSession: true,
        codexRuntime: 'host',
        expectedWslDistro: null,
        requestedAgentTeamsPath: undefined,
        selectedCodexHomePath: agent === 'codex' ? f.codex : null,
        shellOverride: undefined,
        paneKey: null,
        sessionId: undefined,
        spawnIntent: undefined,
        store: f.store,
        claudeAuth: null,
        assertAgentAccess: preparedPtyAgentAccess({
          store: f.store,
          cwd: f.cwd,
          workspaceId,
          agent,
          selectedCodexHomePath: agent === 'codex' ? f.codex : null,
          skipCodexHomeEnv: false,
          stripInheritedOrcaCodexHome: false
        })
      })
    f.settings.agentAccessPolicy = {
      projects: { another: { agents: { claude: {} } } },
      accounts: {}
    }
    f.project.config = { envVars: { OPENAI_API_KEY: 'synthetic-project-key' } }
    const unrestricted = await assemble('codex')
    expect(unrestricted.spawnOptions.env?.OPENAI_API_KEY).toBe('synthetic-project-key')
    expect(unrestricted.spawnOptions.envToDelete).not.toContain('OPENAI_API_KEY')
    const deleted = await assemble('codex', ['OPENAI_API_KEY'])
    expect(deleted.spawnOptions.env?.OPENAI_API_KEY).toBeUndefined()
    expect(deleted.spawnOptions.envToDelete).toContain('OPENAI_API_KEY')

    f.settings.agentAccessPolicy = {
      projects: { project: { agents: { claude: { accountIds: ['claude-saved'] } } } },
      accounts: {}
    }
    await mkdir(join(f.root, '.claude'))
    await writeFile(
      join(f.root, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"engineer@example.org"}}'
    )
    const other = join(f.root, 'other-account')
    await mkdir(other)
    await writeFile(
      join(other, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"other@example.org"}}'
    )
    f.project.config = { envVars: { CLAUDE_CONFIG_DIR: other } }
    await expect(assemble('claude')).rejects.toThrow('could not be verified')

    await writeFile(
      join(f.root, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"other@example.org"}}'
    )
    f.project.config = { envVars: { CLAUDE_CONFIG_DIR: f.claude } }
    expect((await assemble('claude')).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(f.claude)
  } finally {
    vi.unstubAllEnvs()
    await f.dispose()
  }
})
