import { normalizeAgentAccessEnvironment } from './project-agent-access-environment'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { assertPreparedPtyAgentAccess } from './project-agent-access-pty'
import { assertProjectAgentAccess, assertProjectAgentAllowed } from './project-agent-access'

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('checks the selected Codex home and inherited API authentication for recognized raw commands', async () => {
  const root = await mkdtemp(join(tmpdir(), 'access-pty-'))
  roots.push(root)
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
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-inherited-key')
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
