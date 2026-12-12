import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { withCodexStartupImageCommand } from '../../../shared/agent-launch/startup/codex-startup-image-command'
import { quoteStartupArg } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { AGENT_IDENTITY_ENV_KEYS } from './project-agent-access-environment'
import { assertProjectAgentAccess } from './project-agent-access'
import { assertPreparedPtyAgentAccess } from './project-agent-access-pty'
import { agentAccessCommandAgent, agentAccessCommandContext } from './agent-access-command-args'
import { ProjectAgentAccessError } from './project-agent-access-error'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))

afterEach(() => vi.unstubAllEnvs())

it('refuses excessive launcher nesting in identity and fallback parsing without a policy bypass', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = { cwd: f.cwd, env: f.env, agent: undefined, shell: 'posix' as const }
    const command = `${'command '.repeat(128)}claude`
    const opaque = `${'command '.repeat(128)}CLAUDE_CONFIG_DIR="$SYNTHETIC_HOME" claude`
    for (const nested of [command, opaque]) {
      expect(() => agentAccessCommandContext(nested, f.env, f.cwd, 'posix')).toThrow(
        ProjectAgentAccessError
      )
      expect(() => agentAccessCommandAgent(nested, 'posix')).toThrow(ProjectAgentAccessError)
      await expect(
        assertProjectAgentAccess({ ...input, store: f.store, command: nested })
      ).rejects.toThrow('launcher nesting could not be verified')
    }
    for (const policy of [undefined, { projects: {}, accounts: {} }]) {
      const store = {
        ...f.store,
        getSettings: () => ({ ...f.settings, agentAccessPolicy: policy })
      }
      await expect(assertProjectAgentAccess({ ...input, store, command })).resolves.toBeUndefined()
    }
    await expect(
      assertProjectAgentAccess({ store: f.store, env: f.env, agent: undefined })
    ).resolves.toBeUndefined()
    const unsets = 'command exec env -u ANTHROPIC_API_KEY claude'
    const env = { ...f.env, ANTHROPIC_API_KEY: 'synthetic-key' }
    expect(agentAccessCommandContext(unsets, env, f.cwd, 'posix')?.env.ANTHROPIC_API_KEY).toBe(
      undefined
    )
    expect(agentAccessCommandAgent(unsets, 'posix')).toBe('claude')
    await expect(
      assertProjectAgentAccess({ ...input, store: f.store, command: unsets, env })
    ).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('checks the actual Codex arguments through image wrappers and rejects forbidden headless launches', async () => {
  const f = await accountAccessConfigFixture()
  try {
    for (const shell of ['posix', 'powershell'] as const) {
      const input = { store: f.store, cwd: f.cwd, agent: undefined, shell, env: f.env }
      const command = withCodexStartupImageCommand('/opt/bin/codex -c model="gpt-test"', shell)
      await expect(assertProjectAgentAccess({ ...input, command })).resolves.toBeUndefined()
      const overridden = withCodexStartupImageCommand(
        '/opt/bin/codex -c model_provider=custom',
        shell
      )
      await expect(assertProjectAgentAccess({ ...input, command: overridden })).rejects.toThrow(
        'could not be verified'
      )
    }
    await expect(
      assertProjectAgentAccess({
        store: f.store,
        cwd: f.cwd,
        agent: undefined,
        env: { ...f.env, CODEX_API_KEY: 'synthetic-key' },
        command: 'codex exec "synthetic prompt"'
      })
    ).rejects.toThrow('could not be verified')
    f.settings.agentAccessPolicy.projects.project.agents = {
      codex: { accountIds: ['codex-saved'] }
    }
    await expect(
      assertProjectAgentAccess({
        store: f.store,
        cwd: f.cwd,
        agent: undefined,
        env: f.env,
        command: 'claude -p "synthetic prompt"'
      })
    ).rejects.toThrow('not allowed')
  } finally {
    await f.dispose()
  }
})

it('verifies literal command-local account homes and unsets instead of the outer environment', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const other = join(f.root, 'other')
    await mkdir(other)
    await writeFile(
      join(other, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"other@example.org"}}'
    )
    f.settings.claudeManagedAccounts.push({
      ...f.settings.claudeManagedAccounts[0],
      id: 'other',
      email: 'other@example.org',
      managedAuthPath: other
    })
    const input = {
      store: f.store,
      cwd: f.cwd,
      agent: 'claude',
      env: f.env,
      shell: 'posix' as const
    }
    await expect(
      assertProjectAgentAccess({
        ...input,
        command: `CLAUDE_CONFIG_DIR=${quoteStartupArg(other, 'posix')} claude --resume synthetic`
      })
    ).rejects.toThrow('not allowed')
    for (const launcher of ['env ', 'env --\t']) {
      const command = (dir: string) =>
        `${launcher}CLAUDE_CONFIG_DIR=${quoteStartupArg(dir, 'posix')} claude --resume synthetic`
      await expect(
        assertProjectAgentAccess({ ...input, command: command(f.claude) })
      ).resolves.toBeUndefined()
      await expect(assertProjectAgentAccess({ ...input, command: command(other) })).rejects.toThrow(
        'not allowed'
      )
    }
    await expect(
      assertProjectAgentAccess({
        ...input,
        shell: 'powershell',
        command: `$env:CLAUDE_CONFIG_DIR=${quoteStartupArg(other, 'powershell')}; & claude --resume synthetic`
      })
    ).rejects.toThrow('not allowed')
    await expect(
      assertProjectAgentAccess({
        ...input,
        shell: 'cmd',
        command: `set "CLAUDE_CONFIG_DIR=${other}" & claude --resume synthetic`
      })
    ).rejects.toThrow('not allowed')
    await expect(
      assertProjectAgentAccess({
        ...input,
        env: { ...f.env, ANTHROPIC_API_KEY: 'synthetic-key' },
        command: 'env -u ANTHROPIC_API_KEY claude'
      })
    ).resolves.toBeUndefined()
    expect(f.env.CLAUDE_CONFIG_DIR).toBe(f.claude)
    await expect(
      assertProjectAgentAccess({ ...input, command: 'CLAUDE_CONFIG_DIR="$OTHER_ACCOUNT" claude' })
    ).rejects.toThrow('could not be verified')
    await expect(
      assertProjectAgentAccess({
        ...input,
        agent: undefined,
        command: 'CLAUDE_CONFIG_DIR="$OTHER_ACCOUNT" claude'
      })
    ).rejects.toThrow('could not be verified')
    await expect(
      assertProjectAgentAccess({ ...input, command: 'claude "$EXTRA_CREDENTIAL_FLAGS"' })
    ).rejects.toThrow('could not be verified')
    await expect(assertProjectAgentAccess({ ...input, command: 'claude\ncodex' })).rejects.toThrow(
      'could not be verified'
    )
  } finally {
    await f.dispose()
  }
})

it('checks settings in the command directory without dropping the original project restriction', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const outside = join(f.root, 'outside')
    await mkdir(join(outside, '.claude'), { recursive: true })
    await writeFile(
      join(outside, '.claude', 'settings.json'),
      '{"apiKeyHelper":"must-never-execute"}'
    )
    const input = {
      store: f.store,
      cwd: f.cwd,
      agent: 'claude',
      env: f.env,
      shell: 'posix' as const,
      command: `cd ${quoteStartupArg(outside, 'posix')} && claude`
    }
    await expect(assertProjectAgentAccess(input)).rejects.toThrow('could not be verified')
    f.settings.agentAccessPolicy.projects.project.agents = {
      codex: { accountIds: ['codex-saved'] }
    }
    await expect(assertProjectAgentAccess(input)).rejects.toThrow('not allowed')
  } finally {
    await f.dispose()
  }
})

it('checks Codex CLI directories together with outer and shell-prefix project scopes', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const denied = join(f.root, 'denied')
    await mkdir(denied)
    f.settings.agentAccessPolicy.projects.denied = { agents: {} }
    const store = {
      ...f.store,
      getRepos: () => [
        ...f.store.getRepos(),
        { ...f.store.getRepos()[0], id: 'denied-repo', path: denied }
      ],
      getProjects: () => [
        ...f.store.getProjects(),
        { ...f.project, id: 'denied', sourceRepoIds: ['denied-repo'] }
      ]
    }
    const input = { store, cwd: f.cwd, agent: 'codex', env: f.env, shell: 'posix' as const }
    const quoted = quoteStartupArg(denied, 'posix')
    for (const command of [
      `codex -C ${quoted}`,
      `codex --cd=${quoted}`,
      `codex -C${quoted}`,
      `codex -C=${quoted}`,
      `codex exec --cd ${quoted} 'synthetic prompt'`,
      `node /synthetic/node_modules/@openai/codex/bin/codex.js -C ${quoted}`,
      `cd ${quoted} && codex -C ${quoteStartupArg(f.cwd, 'posix')}`
    ]) {
      await expect(assertProjectAgentAccess({ ...input, command })).rejects.toThrow('not allowed')
    }
    f.settings.agentAccessPolicy.projects.project.agents = { codex: {} }
    await expect(
      assertProjectAgentAccess({ ...input, command: `cd ${quoted} && codex "$SYNTHETIC_PROMPT"` })
    ).rejects.toThrow('not allowed')
    await expect(
      assertProjectAgentAccess({ ...input, command: `codex -- --cd=${quoted}` })
    ).resolves.toBeUndefined()
    await expect(
      assertProjectAgentAccess({ ...input, command: 'codex --synthetic-ordinary-switch' })
    ).resolves.toBeUndefined()
    for (const command of [
      `codex --model '-C' ${quoted}`,
      `codex --image '-C' ${quoted}`,
      `codex --output-schema '-C' ${quoted}`
    ]) {
      expect(agentAccessCommandContext(command, f.env, f.cwd, 'posix')?.cwd).toBe(f.cwd)
    }
    f.settings.agentAccessPolicy.projects.project.agents = {}
    await expect(
      assertProjectAgentAccess({
        ...input,
        command: `codex -C ${quoteStartupArg(f.codex, 'posix')}`
      })
    ).rejects.toThrow('not allowed')
  } finally {
    await f.dispose()
  }
})

it('refuses PowerShell stop-parsing and splatting that can hide authentication arguments', async () => {
  const f = await accountAccessConfigFixture()
  try {
    const input = {
      store: f.store,
      cwd: f.cwd,
      agent: 'claude',
      shell: 'powershell' as const,
      env: { ...f.env, SYNTHETIC_ARGS: '--settings=synthetic.json' }
    }
    for (const command of ['claude --% %SYNTHETIC_ARGS%', 'claude @env:SYNTHETIC_ARGS']) {
      await expect(assertProjectAgentAccess({ ...input, command })).rejects.toThrow(
        'could not be verified'
      )
    }
    await expect(
      assertProjectAgentAccess({ ...input, command: "claude '@env:SYNTHETIC_ARGS'" })
    ).resolves.toBeUndefined()
    await expect(
      assertProjectAgentAccess({ ...input, command: 'claude "%SYNTHETIC_ARGS%"' })
    ).resolves.toBeUndefined()
  } finally {
    await f.dispose()
  }
})

it('refuses relative account homes that would read an allowed login from Orca cwd instead of the child cwd', async () => {
  const f = await accountAccessConfigFixture()
  const relativeHome = (path: string) => {
    const fromProcess = relative(process.cwd(), path)
    return isAbsolute(fromProcess) ? relative(f.cwd, path) : fromProcess
  }
  try {
    const input = {
      store: f.store,
      cwd: f.cwd,
      agent: 'claude',
      command: 'claude',
      env: { ...f.env, CLAUDE_CONFIG_DIR: relativeHome(f.claude) }
    }
    await expect(assertProjectAgentAccess(input)).rejects.toThrow('could not be verified')
    await expect(
      assertProjectAgentAccess({
        ...input,
        agent: 'codex',
        command: 'codex',
        env: { ...f.env, CODEX_HOME: relativeHome(f.codex) }
      })
    ).rejects.toThrow('could not be verified')
    await writeFile(
      join(f.root, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"engineer@example.org"}}'
    )
    await expect(
      assertProjectAgentAccess({ ...input, env: { HOME: relativeHome(f.root) } })
    ).rejects.toThrow('could not be verified')
  } finally {
    await f.dispose()
  }
})

it('pins the first checked Claude profile while preserving an explicit system-default resume', async () => {
  for (const key of AGENT_IDENTITY_ENV_KEYS) {
    vi.stubEnv(key, undefined)
  }
  vi.stubEnv('ORCA_ACCESS_AUDIT_CANARY', 'synthetic-private-canary')
  const f = await accountAccessConfigFixture()
  try {
    const input = {
      store: f.store,
      cwd: f.cwd,
      agent: 'claude',
      command: 'claude',
      shell: 'posix' as const,
      env: {
        ...f.env,
        USERPROFILE: f.root,
        ORCA_CLAUDE_PROFILE_POINTER: join(f.root, 'mutable-pointer'),
        ORCA_CLAUDE_INJECTED_CONFIG_DIR: f.claude
      },
      selectedCodexHomePath: null,
      skipCodexHomeEnv: false,
      stripInheritedOrcaCodexHome: false
    }
    const pinned = await assertPreparedPtyAgentAccess(input)
    expect(pinned?.env.CLAUDE_CONFIG_DIR).toBe(f.claude)
    expect(Object.hasOwn(pinned?.env ?? {}, 'ORCA_CLAUDE_PROFILE_POINTER')).toBe(false)
    expect(Object.hasOwn(pinned?.env ?? {}, 'ORCA_ACCESS_AUDIT_CANARY')).toBe(false)
    expect(pinned?.envToDelete).toContain('ORCA_CLAUDE_PROFILE_POINTER')
    await writeFile(
      join(f.root, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"other@example.org"}}'
    )
    await expect(
      assertPreparedPtyAgentAccess({
        ...input,
        command: 'ORCA_CLAUDE_PROFILE_POINTER=/dev/null claude --resume synthetic'
      })
    ).rejects.toThrow('could not be verified')
    await writeFile(
      join(f.root, '.claude.json'),
      '{"oauthAccount":{"emailAddress":"engineer@example.org"}}'
    )
    await expect(
      assertPreparedPtyAgentAccess({
        ...input,
        command: 'ORCA_CLAUDE_PROFILE_POINTER=/dev/null claude --resume synthetic'
      })
    ).resolves.toMatchObject({ env: { CLAUDE_CONFIG_DIR: f.claude } })
    const defaultResume = await assertPreparedPtyAgentAccess({
      ...input,
      command: 'ORCA_CLAUDE_PROFILE_POINTER=/dev/null claude --resume synthetic'
    })
    expect(defaultResume?.env.ORCA_CLAUDE_PROFILE_POINTER).toBe('/dev/null')
    expect(defaultResume?.envToDelete).not.toContain('ORCA_CLAUDE_PROFILE_POINTER')
    await expect(
      assertPreparedPtyAgentAccess({
        ...input,
        command: `ORCA_CLAUDE_PROFILE_POINTER=${quoteStartupArg(join(f.root, 'other-pointer'), 'posix')} claude`
      })
    ).rejects.toThrow('could not be verified')
  } finally {
    await f.dispose()
  }
})
