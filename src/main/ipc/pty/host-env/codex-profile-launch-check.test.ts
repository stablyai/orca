import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { codexProfileHomeBinding } from '../../../codex/configuration/homes/codex-profile-home-binding'
import { CODEX_PROFILE_HOME_BINDING_ENV } from '../../../../shared/agent-launch/startup/codex-profile'
import {
  createSequencedSetupAgentCommands,
  SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV
} from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  assertCodexProfileFileForLaunch,
  codexProfileLaunchEnv
} from './codex-profile-launch-check'

const wslProfiles = vi.hoisted((): { list: string[]; lastHome?: string; guestHome: string } => ({
  list: [],
  guestHome: '/home/u/.codex'
}))
vi.mock('../../../agent-profiles/list-wsl-agent-profiles', () => ({
  listWslAgentProfiles: async (
    _target: unknown,
    _agent: unknown,
    overrides: { codexHome?: string }
  ) => {
    wslProfiles.lastHome = overrides.codexHome
    return wslProfiles.list
  },
  resolveWslCodexHomePath: async () => wslProfiles.guestHome
}))

let home: string | undefined
let otherHome: string | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  wslProfiles.list = []
  wslProfiles.lastHome = undefined
  for (const dir of [home, otherHome]) {
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

// Another program's `-p` is not a Codex profile, so it must not refuse a launch that names none.
it.skipIf(process.platform === 'win32')(
  'checks only the profile the Codex command itself names',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    const check = (launchCommand: string) =>
      assertCodexProfileFileForLaunch({
        launchCommand,
        selectedCodexHomePath: home!,
        env: {},
        shell: 'posix',
        cwd: undefined
      })
    await expect(check('nix-shell -p codex --run codex')).resolves.toBeUndefined()
    await expect(check("codex '--profile' 'local'")).rejects.toThrow(
      /Codex profile "local" was not found/
    )
    await writeFile(join(home, 'local.config.toml'), 'model = "m"\n')
    await expect(check("codex '--profile' 'local'")).resolves.toBeUndefined()
  }
)

// The line is split as the shell that runs it splits it, or the Codex command is not found.
it.skipIf(process.platform === 'win32')(
  'finds the profile in a Git Bash or PowerShell line',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    const check = (launchCommand: string, shell: AgentStartupShell) =>
      assertCodexProfileFileForLaunch({
        launchCommand,
        selectedCodexHomePath: home!,
        env: {},
        shell,
        cwd: undefined
      })
    const missing = /Codex profile "local" was not found/
    await expect(
      check('/c/Program\\ Files/Codex/codex.exe --profile local', 'posix')
    ).rejects.toThrow(missing)
    await expect(
      check("& 'C:\\Program Files\\Codex\\codex.exe' --profile local", 'powershell')
    ).rejects.toThrow(missing)
  }
)

it.skipIf(process.platform === 'win32')(
  'checks a profile in the CODEX_HOME that the command line sets',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    otherHome = await mkdtemp(join(tmpdir(), 'codex-profile-inline-'))
    await writeFile(join(otherHome, 'work.config.toml'), 'model = "m"\n')
    const check = (launchCommand: string) =>
      assertCodexProfileFileForLaunch({
        launchCommand,
        selectedCodexHomePath: home!,
        env: {},
        shell: 'posix',
        cwd: undefined
      })
    await expect(
      check(`CODEX_HOME=${quoteStartupArg(otherHome, 'posix')} codex --profile work`)
    ).resolves.toBeUndefined()
    await expect(
      check(`export CODEX_HOME=${quoteStartupArg(otherHome, 'posix')}; codex --profile work`)
    ).resolves.toBeUndefined()
    await expect(
      check(
        `export CODEX_HOME=${quoteStartupArg(otherHome, 'posix')}; CODEX_HOME=${quoteStartupArg(home, 'posix')} codex --profile work`
      )
    ).rejects.toThrow(/was not found/)
    await expect(
      check(
        `CODEX_HOME=${quoteStartupArg(otherHome, 'posix')}; unset -f CODEX_HOME; codex --profile work`
      )
    ).resolves.toBeUndefined()
    await expect(
      check(`CODEX_HOME=${quoteStartupArg(otherHome, 'posix')}; codex --profile missing`)
    ).rejects.toThrow('missing.config.toml')
    await expect(check('codex --profile work')).rejects.toThrow(
      /Codex profile "work" was not found/
    )
  }
)

it.skipIf(process.platform === 'win32')(
  'checks an empty or relative inline CODEX_HOME, and validates a name it cannot check',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    otherHome = await mkdtemp(join(tmpdir(), 'codex-profile-inline-'))
    // Codex reads ~/.codex for an empty CODEX_HOME.
    vi.stubEnv('HOME', otherHome)
    const check = (launchCommand: string) =>
      assertCodexProfileFileForLaunch({
        launchCommand,
        selectedCodexHomePath: home!,
        env: {},
        shell: 'posix',
        cwd: otherHome
      })
    const missing = /Codex profile "work" was not found/
    await expect(check('CODEX_HOME= codex --profile work')).rejects.toThrow(missing)
    await mkdir(join(otherHome, '.codex'))
    await writeFile(join(otherHome, '.codex', 'work.config.toml'), 'model = "m"\n')
    await expect(check('CODEX_HOME= codex --profile work')).resolves.toBeUndefined()
    // A relative home is the launch directory's.
    await expect(check('CODEX_HOME=rel codex --profile work')).rejects.toThrow(missing)
    await mkdir(join(otherHome, 'rel'))
    await writeFile(join(otherHome, 'rel', 'work.config.toml'), 'model = "m"\n')
    await expect(check('CODEX_HOME=rel codex --profile work')).resolves.toBeUndefined()
    // Validate the name before resolving a shell-expanded home.
    await expect(check('CODEX_HOME=$X codex --profile ../bad')).rejects.toThrow(
      /Codex profile "..\/bad" is not a valid profile name/
    )
    await expect(check("codex --profile '' work")).rejects.toThrow(
      /Codex profile "" is not a valid profile name/
    )
  }
)

it.skipIf(process.platform === 'win32').each([
  ['HOME=/other CODEX_HOME= codex --profile work', 'missing'],
  ['codex # ignored\ncodex --profile work', 'missing'],
  ['cd subdir; CODEX_HOME=rel codex --profile work', 'unknown'],
  ['CODEX_HOME=$X codex --profile work', 'unknown'],
  ['CODEX_HOME=$X codex resume', 'defer'],
  ['CODEX_HOME=$HOME/.codex codex --profile "$PROFILE"', 'invalid'],
  ["codex --profile '$PROFILE'", 'invalid']
])('checks the effective profile in %s', async (launchCommand, expected) => {
  home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
  vi.stubEnv('HOME', home)
  await mkdir(join(home, '.codex'))
  await writeFile(join(home, '.codex', 'work.config.toml'), '')
  const check = assertCodexProfileFileForLaunch({
    launchCommand: launchCommand.replace(
      '/other',
      quoteStartupArg(join(home, 'other home'), 'posix')
    ),
    selectedCodexHomePath: home,
    env: {},
    shell: 'posix',
    cwd: home
  })
  if (expected === 'unknown') {
    await expect(check).rejects.toThrow(/cannot verify/)
    return
  }
  if (expected === 'defer') {
    await expect(check).resolves.toBeUndefined()
    return
  }
  await expect(check).rejects.toThrow(
    expected === 'invalid' ? /not a valid profile name/ : /was not found/
  )
})

it.skipIf(process.platform === 'win32')(
  'checks the default home only for an Orca-owned inherited override',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-inherited-'))
    await mkdir(join(home, '.codex'))
    await writeFile(join(home, '.codex', 'work.config.toml'), '')
    const root = home
    const check = (marker: string) =>
      assertCodexProfileFileForLaunch({
        launchCommand: 'codex --profile work',
        selectedCodexHomePath: null,
        env: { HOME: root, CODEX_HOME: root, ORCA_CODEX_HOME: marker },
        shell: 'posix',
        cwd: home
      })
    await expect(check(home)).resolves.toBeUndefined()
    await expect(check('other')).rejects.toThrow(/was not found/)
  }
)

it.each(['SSH', 'WSL'])('blocks only explicit unverified Codex profiles on %s', async (host) => {
  const launch = (command: string, env = {}, attachOnlyView = false) =>
    codexProfileLaunchEnv(
      {
        launchAgent: 'codex',
        preAdopted: false,
        attachOnlyView,
        agentRunsOnThisHost: host === 'WSL',
        codexSelectionTarget: { runtime: host === 'WSL' ? 'wsl' : 'host' },
        shellOverride: undefined,
        cwd: undefined,
        deps: {}
      },
      command,
      null,
      env
    )
  await expect(launch("codex '--profile' 'work'")).rejects.toThrow(host)
  await expect(
    launch('bash setup', { ORCA_SEQUENCED_STARTUP_COMMAND: 'codex -p work' })
  ).rejects.toThrow(host)
  await expect(launch('codex -- --profile work')).resolves.toEqual({})
  await expect(launch('codex -p work', {}, true)).resolves.toEqual({})
})

it('checks a WSL command home override before approving its profile', async () => {
  wslProfiles.list = ['work']
  const args = {
    launchAgent: 'codex' as const,
    preAdopted: false,
    agentRunsOnThisHost: true,
    codexSelectionTarget: { runtime: 'wsl' as const, wslDistro: 'Ubuntu' },
    shellOverride: undefined,
    cwd: undefined,
    deps: {}
  }
  await expect(
    codexProfileLaunchEnv(args, 'CODEX_HOME=/other codex -p work', null, {})
  ).resolves.toEqual({})
  expect(wslProfiles.lastHome).toBe('/other')
  await expect(
    codexProfileLaunchEnv(args, 'CODEX_HOME=relative codex -p work', null, {})
  ).rejects.toThrow(/absolute path/)
})

it('allows an explicit WSL Codex profile that exists in the guest home', async () => {
  wslProfiles.list = ['work']
  const env = await codexProfileLaunchEnv(
    {
      launchAgent: 'codex',
      preAdopted: false,
      agentRunsOnThisHost: true,
      codexSelectionTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' },
      shellOverride: undefined,
      cwd: undefined,
      deps: {}
    },
    'codex -p work',
    null,
    {}
  )
  expect(env).toEqual({})
})

it('defers a missing profile only to a setup wrapper with a final file check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-profile-setup-'))
  home = root
  const sequence = createSequencedSetupAgentCommands({
    runnerScriptPath: join(root, 'setup.sh'),
    startupCommand: 'codex --profile work',
    platform: 'posix',
    nonce: 'check'
  })
  const check = (
    env: Record<string, string> | undefined,
    launchCommand = sequence.startupCommand,
    envToDelete?: string[]
  ) =>
    assertCodexProfileFileForLaunch({
      launchCommand,
      envToDelete,
      env,
      selectedCodexHomePath: root,
      shell: 'posix',
      cwd: root
    })
  await expect(
    check({ ...sequence.startupEnv, ORCA_SEQUENCED_STARTUP_COMMAND: '' })
  ).rejects.toThrow(/after setup/)
  await expect(check(sequence.startupEnv)).resolves.toMatchObject({
    [`${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_0`]: join(root, 'work.config.toml')
  })
  await expect(
    check({
      ...sequence.startupEnv,
      ORCA_SEQUENCED_STARTUP_SCRIPT: SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV
    })
  ).rejects.toThrow(/after setup/)
  await expect(check(sequence.startupEnv, 'codex -p other')).rejects.toThrow(/after setup/)
  await expect(check({ CODEX_HOME: root }, 'codex -p work', ['HOME'])).rejects.toThrow(
    /being removed/
  )
})

it('rejects a matching profile name after a managed account switch and consumes the binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-bound-'))
  home = root
  await writeFile(join(root, 'work.config.toml'), 'model="m"')
  const launch = (binding: string) =>
    codexProfileLaunchEnv(
      {
        launchAgent: 'codex',
        preAdopted: false,
        agentRunsOnThisHost: true,
        codexSelectionTarget: { runtime: 'host' },
        shellOverride: undefined,
        cwd: root,
        deps: {}
      },
      'codex --profile work',
      root,
      { [CODEX_PROFILE_HOME_BINDING_ENV]: binding }
    )
  await expect(launch(codexProfileHomeBinding(root, 'old'))).rejects.toThrow(/account changed/)
  await expect(launch(codexProfileHomeBinding(join(root, 'other')))).rejects.toThrow(
    /account changed/
  )
  await expect(launch(codexProfileHomeBinding(root))).resolves.toEqual({})
})

it.skipIf(process.platform === 'win32')(
  'checks the system home when resuming without an inherited overlay',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-system-'))
    await mkdir(join(home, '.codex'))
    await writeFile(join(home, '.codex', 'work.config.toml'), 'model="test"')
    const args = {
      launchCommand: 'codex -p work',
      selectedCodexHomePath: null,
      env: { HOME: home, CODEX_HOME: home },
      shell: 'posix' as const,
      cwd: home
    }
    await expect(
      assertCodexProfileFileForLaunch({ ...args, envToDelete: ['CODEX_HOME', 'ORCA_CODEX_HOME'] })
    ).resolves.toBeUndefined()
    await expect(assertCodexProfileFileForLaunch(args)).rejects.toThrow(/not found/)
  }
)

it('accepts a Windows setup gate from cmd', async () => {
  const gate = createSequencedSetupAgentCommands({
    runnerScriptPath: 'C:/setup.cmd',
    startupCommand: 'codex -p work',
    platform: 'windows'
  })
  await expect(
    assertCodexProfileFileForLaunch({
      launchCommand: gate.startupCommand,
      env: gate.startupEnv,
      shell: 'cmd',
      cwd: tmpdir(),
      selectedCodexHomePath: tmpdir()
    })
  ).resolves.toMatchObject({
    [`${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_0`]: join(tmpdir(), 'work.config.toml')
  })
})
