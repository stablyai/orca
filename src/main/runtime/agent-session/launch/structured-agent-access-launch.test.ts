import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead
} from './structured-agent-launch-composition'
import { acpLaunchSpecFor } from '../../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import {
  assertProjectAgentAccess,
  verifiedLaunchAccount
} from '../../../agent-launch/access/project-agent-access'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { accountAccessConfigFixture } from '../../../agent-launch/access/account-access-config.test-fixture'
import { isolateAccessSettings } from '../../../agent-launch/access/project-agent-access-settings.test-fixture'
import {
  CLAUDE_ACCESS_ENV_KEYS,
  CODEX_ACCESS_ENV_KEYS
} from '../../../agent-launch/access/project-agent-access-environment'

vi.mock('../../../agent-launch/access/agent-access-settings-reader', () => ({
  readAgentAccessFile: vi.fn()
}))

it('refuses a cold launch using the final per-session environment before it can return a process launch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'access-cold-'))
  try {
    await isolateAccessSettings(root)
    for (const key of CODEX_ACCESS_ENV_KEYS) {
      vi.stubEnv(key, undefined)
    }
    vi.stubEnv('ORCA_TEST_PRIVATE_PARENT', 'synthetic-host-only')
    const cwd = join(root, 'project'),
      home = join(root, 'account')
    await mkdir(cwd)
    await mkdir(home)
    const payload = Buffer.from(JSON.stringify({ email: 'engineer@example.org' })).toString(
      'base64url'
    )
    await writeFile(
      join(home, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `header.${payload}.signature` } })
    )
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex' as const,
      providerHandleChain: [],
      accountHome: { variable: 'CODEX_HOME', path: home },
      launchDirectory: cwd
    }
    const settings = {
      projects: { project: { agents: { codex: { accountIds: ['saved'] } } } },
      accounts: {}
    }
    const policyStore = {
      getRepos: () => [{ id: 'repo', path: cwd }],
      getProjects: () => [{ id: 'project', sourceRepoIds: ['repo'] }],
      getWorktreeMeta: () => ({}),
      getSettings: () => ({
        agentAccessPolicy: settings,
        codexManagedAccounts: [
          {
            id: 'saved',
            email: 'engineer@example.org',
            managedHomePath: home,
            createdAt: 0,
            updatedAt: 0,
            lastAuthenticatedAt: 0
          }
        ]
      })
    }
    let sessionEnv: Record<string, string> = { OPENAI_API_KEY: 'synthetic-bot-key' }
    let deleted: string[] = []
    let launchArgs: string[] = []
    const resolve = composeStructuredLaunch(
      CODEX_STRUCTURED_AGENT,
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => cwd,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({}),
        resolveSessionEnv: async () => sessionEnv,
        verifyLaunchAccess: async (_record, launchCwd, env, configuration) => {
          await assertProjectAgentAccess({
            store: policyStore,
            cwd: launchCwd,
            agent: 'codex',
            env,
            args: configuration.args ?? undefined
          })
          return { accountId: 'saved', enforceAccountAccess: true }
        }
      },
      async () => ({
        launch: { args: launchArgs },
        env: { HOME: root, CODEX_HOME: home },
        inheritedEnvToDelete: deleted
      })
    )
    const request = {
      identity: {
        sessionId: record.sessionId,
        providerHandle: null,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'codex' as const
      },
      spawnToken: 'test-spawn'
    }
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    sessionEnv = {}
    const launch = await resolve(request)
    expect(launch.accessAccountId).toBe('saved')
    expect(launch.env.CODEX_HOME).toBe(home)
    expect(launch.env.ORCA_TEST_PRIVATE_PARENT).toBeUndefined()
    expect(launch.envToDelete).toContain('OPENAI_API_KEY')
    launchArgs = ['-c', 'model_provider=custom']
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    launchArgs = []
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-parent-key')
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    deleted = ['OPENAI_API_KEY']
    expect((await resolve(request)).env.OPENAI_API_KEY).toBeUndefined()
    settings.projects.project.agents.codex.accountIds = []
    await expect(resolve(request)).rejects.toThrow('not allowed')
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('refuses a conversation copy launch for a blocked agent and admits it once allowed', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const spec = acpLaunchSpecFor('opencode')
    if (!spec) {
      throw new Error('OpenCode launch spec missing')
    }
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'opencode' as const,
      providerHandleChain: [],
      accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } } as const,
      launchDirectory: f.cwd
    }
    const read = composeStructuredLaunchRead(
      acpStructuredAgentDefinition(spec),
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => f.cwd,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({}),
        verifyLaunchAccess: async (source, cwd, env) => {
          await assertProjectAgentAccess({ store: f.store, cwd, agent: source.provider, env })
          return { accountId: null, enforceAccountAccess: false }
        }
      },
      async () => ({ launch: { command: 'opencode' }, env: f.env, inheritedEnvToDelete: [] })
    )
    const identity = {
      sessionId: record.sessionId,
      providerHandle: null,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: record.provider
    }
    await expect(read(identity)).rejects.toMatchObject({ code: 'project_agent_access_denied' })
    f.settings.agentAccessPolicy.projects.project = { agents: { opencode: {} } }
    await expect(read(identity)).resolves.toMatchObject({ cwd: f.cwd, command: 'opencode' })
  } finally {
    await f.dispose()
  }
})

it('checks Claude SDK settings and command arguments before returning a cold native launch', async () => {
  const f = await accountAccessConfigFixture()
  try {
    for (const key of CLAUDE_ACCESS_ENV_KEYS) {
      vi.stubEnv(key, undefined)
    }
    vi.stubEnv('ORCA_TEST_PRIVATE_PARENT', 'synthetic-host-only')
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'claude' as const,
      providerHandleChain: [],
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: f.claude },
      launchDirectory: f.cwd
    }
    let settings: Record<string, unknown> = { apiKeyHelper: 'never-execute-this' }
    let claudeConfigDir = f.claude
    let env: Record<string, string> = f.env
    let prefixArgs: string[] = []
    const resolve = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => f.cwd,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({}),
        verifyLaunchAccess: async (_record, cwd, env, configuration) => {
          const accountId = await verifiedLaunchAccount(
            f.store,
            'claude',
            env,
            cwd,
            configuration.args,
            configuration.settings
          )
          await assertProjectAgentAccess({
            store: f.store,
            cwd,
            agent: 'claude',
            identity: { accountId: accountId ?? null }
          })
          return { accountId: accountId ?? null, enforceAccountAccess: true }
        }
      },
      async () => ({
        launch: { prefixArgs, claudeConfigDir, options: { settings } },
        env,
        inheritedEnvToDelete: []
      })
    )
    const request = {
      identity: {
        sessionId: record.sessionId,
        providerHandle: null,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'claude' as const
      },
      spawnToken: 'test-spawn'
    }
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    settings = { fastMode: false }
    const allowed = await resolve(request)
    expect(allowed.accessAccountId).toBe('claude-saved')
    expect(allowed.env.ORCA_TEST_PRIVATE_PARENT).toBeUndefined()
    expect(allowed.envToDelete).toContain('ANTHROPIC_API_KEY')
    if (process.platform === 'win32') {
      expect(allowed.env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(f.claude)
    } else {
      expect(allowed.envToDelete).toContain('CLAUDE_SECURESTORAGE_CONFIG_DIR')
    }
    vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', join(f.root, 'other'))
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', undefined)
    claudeConfigDir = join(f.root, 'other')
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    claudeConfigDir = f.claude
    vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic-parent-key')
    // The Claude transport strips inherited auth. An explicit launch credential survives.
    expect((await resolve(request)).env.ANTHROPIC_API_KEY).toBeUndefined()
    env = { ...f.env, ANTHROPIC_API_KEY: 'synthetic-explicit-key' }
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    env = f.env
    vi.stubEnv('ANTHROPIC_API_KEY', undefined)
    prefixArgs = ['--settings', '{"env":{"ANTHROPIC_API_KEY":"synthetic"}}']
    await expect(resolve(request)).rejects.toThrow('could not be verified')
  } finally {
    vi.unstubAllEnvs()
    await f.dispose()
  }
})
