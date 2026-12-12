import {
  AGENT_IDENTITY_ENV_KEYS,
  normalizeAgentAccessEnvironment
} from './project-agent-access-environment'
import { copyFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { assertPreparedPtyAgentAccess } from './project-agent-access-pty'
import { assertProjectAgentAccess, assertProjectAgentAllowed } from './project-agent-access'
import { isolateAccessSettings } from './project-agent-access-settings.test-fixture'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('refuses conflicting Codex home deletions and pins a genuinely absent-home fallback for both providers', async () => {
  for (const key of AGENT_IDENTITY_ENV_KEYS) {
    vi.stubEnv(key, undefined)
  }
  const f = await accountAccessConfigFixture()
  try {
    vi.stubEnv('USERPROFILE', f.root)
    const input = {
      store: f.store,
      cwd: f.cwd,
      agent: 'codex',
      command: 'codex',
      env: f.env,
      selectedCodexHomePath: f.codex,
      skipCodexHomeEnv: false,
      stripInheritedOrcaCodexHome: false
    }
    await expect(
      assertPreparedPtyAgentAccess({ ...input, envToDelete: ['CODEX_HOME', 'ORCA_CODEX_HOME'] })
    ).rejects.toThrow('conflicting Codex home selectors')
    await expect(
      assertPreparedPtyAgentAccess({ ...input, envToDelete: ['ORCA_CODEX_HOME'] })
    ).rejects.toThrow('conflicting Codex home selectors')
    await expect(
      assertPreparedPtyAgentAccess({ ...input, envToDelete: ['CODEX_HOME'] })
    ).rejects.toThrow('conflicting Codex home selectors')
    await expect(
      assertPreparedPtyAgentAccess({
        ...input,
        selectedCodexHomePath: null,
        env: { ...f.env, ORCA_CODEX_HOME: join(f.root, 'unverified-home') }
      })
    ).rejects.toThrow('conflicting Codex home selectors')

    const fallback = join(f.root, '.codex')
    await mkdir(fallback)
    await copyFile(join(f.codex, 'auth.json'), join(fallback, 'auth.json'))
    await expect(
      assertPreparedPtyAgentAccess({
        ...input,
        selectedCodexHomePath: null,
        env: { HOME: f.root, ORCA_CODEX_HOME: join(f.root, 'unverified-home') }
      })
    ).rejects.toThrow('conflicting Codex home selectors')
    const checked = await assertPreparedPtyAgentAccess({
      ...input,
      selectedCodexHomePath: null,
      envToDelete: ['CODEX_HOME', 'ORCA_CODEX_HOME']
    })
    expect(checked?.env.HOME).toBe(f.root)
    expect(checked?.env.CODEX_HOME).toBeUndefined()
    expect(checked?.env.ORCA_CODEX_HOME).toBeUndefined()
    vi.stubEnv('HOME', join(f.root, 'daemon-home'))
    vi.stubEnv('CODEX_HOME', join(f.root, 'daemon-codex'))
    vi.stubEnv('ORCA_CODEX_HOME', join(f.root, 'daemon-codex'))
    const defaultCleanup = await assertPreparedPtyAgentAccess({
      ...input,
      env: { HOME: f.root },
      selectedCodexHomePath: null,
      stripInheritedOrcaCodexHome: true,
      envToDelete: ['ORCA_CODEX_HOME']
    })
    expect(defaultCleanup?.env.HOME).toBe(f.root)
    expect(defaultCleanup?.env.CODEX_HOME).toBeUndefined()
    expect(defaultCleanup?.env.ORCA_CODEX_HOME).toBeUndefined()
    expect(defaultCleanup?.envToDelete).toContain('CODEX_HOME')
    const local = buildInheritedLocalPtyEnvironment(checked?.env, checked?.envToDelete)
    const daemon = createDaemonPtyEnvironment({
      sessionId: 'synthetic',
      cols: 80,
      rows: 24,
      env: checked?.env,
      envToDelete: checked?.envToDelete
    })
    expect(local.HOME).toBe(f.root)
    expect(daemon.HOME).toBe(f.root)
    expect(local.CODEX_HOME).toBeUndefined()
    expect(daemon.CODEX_HOME).toBeUndefined()
    expect(local.ORCA_CODEX_HOME).toBeUndefined()
    expect(daemon.ORCA_CODEX_HOME).toBeUndefined()
    const userHome = await assertPreparedPtyAgentAccess({
      ...input,
      selectedCodexHomePath: null,
      env: {
        HOME: f.root,
        CODEX_HOME: f.codex,
        ORCA_CODEX_HOME: join(f.root, 'obsolete-orca-home')
      },
      stripInheritedOrcaCodexHome: true,
      envToDelete: ['ORCA_CODEX_HOME']
    })
    expect(userHome?.env.CODEX_HOME).toBe(f.codex)
    expect(userHome?.env.ORCA_CODEX_HOME).toBe('')
    vi.stubEnv('CODEX_HOME', f.codex)
    vi.stubEnv('ORCA_CODEX_HOME', f.codex)
    const userLocal = buildInheritedLocalPtyEnvironment(userHome?.env, userHome?.envToDelete)
    const userDaemon = createDaemonPtyEnvironment({
      sessionId: 'synthetic-user',
      cols: 80,
      rows: 24,
      env: userHome?.env,
      envToDelete: userHome?.envToDelete
    })
    expect(userLocal.CODEX_HOME).toBe(f.codex)
    expect(userDaemon.CODEX_HOME).toBe(f.codex)
    expect(userLocal.ORCA_CODEX_HOME).toBeUndefined()
    expect(userDaemon.ORCA_CODEX_HOME).toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('checks the selected Codex home and inherited API authentication for recognized raw commands', async () => {
  for (const key of AGENT_IDENTITY_ENV_KEYS) {
    vi.stubEnv(key, undefined)
  }
  vi.stubEnv('ORCA_ACCESS_AUDIT_CANARY', 'synthetic-private-canary')
  vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic-other-provider-key')
  const root = await mkdtemp(join(tmpdir(), 'access-pty-'))
  roots.push(root)
  await isolateAccessSettings(root)
  const cwd = join(root, 'project'),
    first = join(root, 'first'),
    selected = join(root, 'selected')
  for (const path of [cwd, first, selected]) {
    await mkdir(path)
  }
  const accounts = [
    {
      id: 'first',
      email: 'first@example.org',
      managedHomePath: first,
      createdAt: 0,
      updatedAt: 0,
      lastAuthenticatedAt: 0
    },
    {
      id: 'selected',
      email: 'selected@example.org',
      managedHomePath: selected,
      createdAt: 0,
      updatedAt: 0,
      lastAuthenticatedAt: 0
    }
  ]
  for (const account of accounts) {
    const payload = Buffer.from(JSON.stringify({ email: account.email })).toString('base64url')
    await writeFile(
      join(account.managedHomePath, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `header.${payload}.signature` } })
    )
  }
  let allowed = ['first']
  let agents: Record<string, { accountIds?: string[] }> | undefined
  const store = {
    getRepos: () => [{ id: 'repo', path: cwd }],
    getProjects: () => [{ id: 'project', sourceRepoIds: ['repo'] }],
    getWorktreeMeta: () => ({}),
    getSettings: () => ({
      codexManagedAccounts: accounts,
      agentAccessPolicy: {
        projects: { project: { agents: agents ?? { claude: {}, codex: { accountIds: allowed } } } },
        accounts: {}
      }
    })
  }
  const input = {
    store,
    cwd,
    agent: undefined,
    command: 'codex',
    env: { HOME: root, CODEX_HOME: first },
    selectedCodexHomePath: selected,
    skipCodexHomeEnv: false,
    stripInheritedOrcaCodexHome: false
  }
  vi.stubEnv('OPENAI_API_KEY', undefined)
  await expect(assertPreparedPtyAgentAccess(input)).rejects.toThrow('not allowed')
  await expect(assertPreparedPtyAgentAccess({ ...input, agent: 'claude' })).rejects.toThrow(
    'not allowed'
  )
  allowed = ['selected']
  await expect(assertPreparedPtyAgentAccess({ ...input, wsl: true })).rejects.toThrow(
    'could not be verified'
  )
  await expect(assertPreparedPtyAgentAccess(input)).resolves.toMatchObject({
    env: { CODEX_HOME: selected },
    envToDelete: expect.arrayContaining(['OPENAI_API_KEY'])
  })
  const checked = await assertPreparedPtyAgentAccess(input)
  expect(Object.hasOwn(checked?.env ?? {}, 'ORCA_ACCESS_AUDIT_CANARY')).toBe(false)
  expect(Object.hasOwn(checked?.env ?? {}, 'ANTHROPIC_API_KEY')).toBe(false)
  expect(checked?.envToDelete).not.toContain('ANTHROPIC_API_KEY')
  const unrestricted = await assertPreparedPtyAgentAccess({
    ...input,
    store: {
      ...store,
      getSettings: () => ({
        codexManagedAccounts: accounts,
        agentAccessPolicy: { projects: { another: { agents: {} } }, accounts: {} }
      })
    }
  })
  expect(unrestricted?.env.HOME).toBe(root)
  expect(unrestricted?.env.CODEX_HOME).toBe(first)
  expect(
    Object.keys(unrestricted?.env ?? {}).every((key) => ['HOME', 'CODEX_HOME'].includes(key))
  ).toBe(true)
  expect(unrestricted?.envToDelete).toEqual([])
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-inherited-key')
  agents = { codex: {} }
  const agentOnly = await assertPreparedPtyAgentAccess(input)
  expect(agentOnly?.envToDelete).not.toContain('OPENAI_API_KEY')
  expect(agentOnly?.env.OPENAI_API_KEY).toBeUndefined()
  agents = undefined
  await expect(assertPreparedPtyAgentAccess(input)).rejects.toThrow('could not be verified')
  await expect(
    assertPreparedPtyAgentAccess({ ...input, envToDelete: ['OPENAI_API_KEY'] })
  ).resolves.toMatchObject({ env: { CODEX_HOME: selected } })
  await expect(
    assertProjectAgentAccess({ store, cwd, agent: undefined, command: 'npm test' })
  ).resolves.toBeUndefined()
  await expect(
    assertProjectAgentAccess({
      ...input,
      identity: { accountId: 'selected' },
      env: { ...input.env, OPENAI_API_KEY: 'new-default-for-future-launches' }
    })
  ).resolves.toBeUndefined()
  allowed = []
  await expect(
    assertProjectAgentAccess({ ...input, identity: { accountId: 'selected' } })
  ).rejects.toThrow('not allowed')
  await expect(assertProjectAgentAllowed(input)).resolves.toBeUndefined()
  await expect(assertProjectAgentAccess(input)).rejects.toThrow('not allowed')
  agents = { claude: {} }
  await expect(assertProjectAgentAllowed(input)).rejects.toMatchObject({
    code: 'project_agent_access_denied'
  })
})

it('keeps ordinary shells available to repair an invalid policy while refusing agent launches', async () => {
  const input = {
    store: {
      getSettings: () => ({ agentAccessPolicy: { projects: {}, accounts: {}, revision: -1 } }),
      getRepos: () => [],
      getWorktreeMeta: () => null
    },
    agent: null,
    selectedCodexHomePath: null,
    skipCodexHomeEnv: false,
    stripInheritedOrcaCodexHome: false,
    env: { PATH: '/custom/bin', TERM: 'xterm' },
    envToDelete: ['PATH', 'TERM']
  }
  const shell = await assertPreparedPtyAgentAccess({ ...input, command: 'bash' })
  expect(shell?.env.PATH).toBeUndefined()
  expect(shell?.env.TERM).toBe('xterm')
  await expect(assertPreparedPtyAgentAccess({ ...input, command: 'claude' })).rejects.toThrow(
    'saved policy could not be verified'
  )
})

it('recognizes Windows credential aliases and refuses conflicting identities instead of guessing', () => {
  const windows = normalizeAgentAccessEnvironment(
    { openai_api_key: 'synthetic-key', Codex_Home: 'C:\\accounts\\one' },
    'win32'
  )
  expect(windows?.OPENAI_API_KEY).toBe('synthetic-key')
  expect(windows?.CODEX_HOME).toBe('C:\\accounts\\one')
  expect(
    normalizeAgentAccessEnvironment({ OPENAI_API_KEY: 'first', openai_api_key: 'second' }, 'win32')
  ).toBeNull()
  expect(
    normalizeAgentAccessEnvironment({ CODEX_HOME: '/one', codex_home: '/two' }, 'linux')?.CODEX_HOME
  ).toBe('/one')
})
