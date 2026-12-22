import { expect, it } from 'vitest'
import { buildAgentStartupPlan } from './tui-agent-startup'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { buildSleepingAgentLaunchConfig } from '../../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { codexCommandArgs, codexProfileNameFromFileName } from './codex-profile'
import type { AgentStartupShell } from './tui-agent-startup-shell'

const launch = (profile: string) =>
  buildAgentStartupPlan({
    agent: 'codex',
    prompt: '',
    allowEmptyPromptLaunch: true,
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    agentArgs: '--search',
    sessionOptions: { profile, model: 'gpt-5.5' },
    sessionOptionsOverrideAgentArgs: true
  })

it('keeps file-derived profile names that could escape argv or the Codex home out of the launch', () => {
  for (const name of [
    '../x',
    'a/b',
    'a\\b',
    '..',
    '-c',
    '--config',
    'x y',
    "x'y",
    'x;y',
    '.hidden'
  ]) {
    expect(launch(name)).toBeNull()
    expect(codexProfileNameFromFileName(`${name}.config.toml`)).toBeNull()
  }
  expect(codexProfileNameFromFileName('config.toml')).toBeNull()
})

it('starts, resumes and restarts a Codex thread with the profile it launched with', () => {
  const launched = launch('local')!
  expect(launched.launchCommand).toMatch(/^codex '--profile' 'local' /)
  const recorded = buildSleepingAgentLaunchConfig(JSON.parse(JSON.stringify(launched.launchConfig)))
  for (const sessionOptions of [undefined, { profile: 'local', model: 'gpt-5.5' }]) {
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-1' },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      ...recorded,
      sessionOptions,
      sessionOptionsOverrideAgentArgs: true,
      sessionOptionsOverrideRecordedCommand: sessionOptions !== undefined
    })
    expect(resumed!.launchCommand.match(/'--profile'/g)).toHaveLength(1)
    expect(resumed!.launchCommand).toMatch(/^codex '--profile' 'local' .*'resume' 'thread-1'$/)
  }
})

it('refuses a command override or arguments that name another profile or end Codex options', () => {
  const plan = (override: string, agentArgs?: string) =>
    buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { codex: override },
      platform: 'linux',
      shell: 'posix',
      ...(agentArgs ? { agentArgs } : {}),
      sessionOptions: { profile: 'local' }
    })
  expect(plan('codex --profile local', '--profile other')).toBeNull()
  expect(plan('codex -p local --profile=other')).toBeNull()
  // After `--` Codex reads a prompt, so an appended profile would not select one.
  expect(plan('codex --')).toBeNull()
  // The agent args follow the head, so the head's `--` makes their profile a prompt.
  expect(plan('codex --', '--profile local')).toBeNull()
  // The shell drops a profile appended after a comment.
  expect(plan('codex # note')).toBeNull()
  expect(plan('codex \\')).toBeNull()
  expect(plan('codex -c x=a#b')!.launchCommand).toMatch(/'--profile' 'local'/)
  // A compound line could hand an already named profile to another program.
  expect(plan('codex --search && echo', '--profile local')).toBeNull()
  expect(plan('codex --profile local ; codex')).toBeNull()
  // Codex refuses a second profile flag, even one that names the same profile.
  expect(plan('codex --profile local', '--profile=local')).toBeNull()
  expect(plan('codex -p local', '-p local')).toBeNull()
  expect(plan('codex -plocal', '--profile local')).toBeNull()
  expect(plan('codex -plocal', '--profile other')).toBeNull()
  expect(plan('codex', '-pother')).toBeNull()
  // Only Codex reads the flag: a wrapper could take it as its own and start Codex without it.
  expect(plan('wrapper -p local codex')).toBeNull()
  // One flag that names the profile is kept as it is.
  expect(plan('codex -plocal')!.launchCommand).not.toMatch(/'--profile'/)
})

const codexArgs = (line: string, shell: AgentStartupShell) =>
  codexCommandArgs(line, shell).map((codex) => codex.args)

it('keeps a profile name that a command separator is joined to', () => {
  const profiles = (line: string) => codexArgs(line, 'posix')
  expect(profiles('codex --profile work; echo done')).toEqual([['--profile', 'work']])
  expect(profiles('codex --profile=work; echo done')).toEqual([['--profile=work']])
  expect(profiles('codex --profile work ; echo done')).toEqual([['--profile', 'work']])
})

it('preserves quoted and escaped separators within command words', () => {
  expect(codexCommandArgs("export CODEX_HOME='/tmp/a;b'; codex --profile work", 'posix')).toEqual([
    { args: ['--profile', 'work'], codexHome: '/tmp/a;b', home: undefined, cwdChanged: false }
  ])
  expect(codexArgs('codex a\\&b; echo done', 'posix')).toEqual([['a&b']])
  expect(codexArgs("codex 'a;b'; echo done", 'powershell')).toEqual([['a;b']])
  expect(codexArgs('codex "a&b"& echo done', 'cmd')).toEqual([['a&b']])
})

it('checks an env-wrapped Codex invocation against its child environment', () => {
  const command = "env -u HOME -- CODEX_HOME='/tmp/a;b' codex --profile work; codex -p original"
  expect(codexCommandArgs(command, 'posix', '/inherited')).toEqual([
    { args: ['--profile', 'work'], codexHome: '/tmp/a;b', home: null, cwdChanged: false },
    { args: ['-p', 'original'], codexHome: '/inherited', home: undefined, cwdChanged: false }
  ])
  expect(
    codexCommandArgs('/usr/bin/env --unset=CODEX_HOME codex -p work', 'posix', '/inherited')[0]
      .codexHome
  ).toBe('')
  expect(codexCommandArgs('nix-shell -p codex', 'posix')).toEqual([])
})

// The shell drops a comment, so its words name no profile and its separators start no command.
it('ends the Codex arguments at an unquoted shell comment', () => {
  expect(codexArgs('codex # --profile missing', 'posix')).toEqual([[]])
  expect(codexArgs('codex --profile local # ; codex --profile missing', 'posix')).toEqual([
    ['--profile', 'local']
  ])
  expect(codexArgs('codex # --profile missing', 'powershell')).toEqual([[]])
  expect(codexArgs('codex \'#\' "#x" -c x=a#b', 'posix')).toEqual([['#', '#x', '-c', 'x=a#b']])
  for (const shell of ['posix', 'powershell'] as const) {
    expect(codexArgs('codex # "\ncodex --profile missing\n# "', shell)).toEqual([
      [],
      ['--profile', 'missing']
    ])
  }
  // cmd has no `#` comment.
  expect(codexArgs('codex # x', 'cmd')).toEqual([['#', 'x']])
})

it('keeps a quoted empty argument', () => {
  expect(codexArgs("codex --profile '' work", 'posix')).toEqual([['--profile', '', 'work']])
})

it('accepts a PowerShell call operator only before a plain Codex executable', () => {
  const plan = (command: string) =>
    buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { codex: command },
      platform: 'win32',
      shell: 'powershell',
      sessionOptions: { profile: 'work' }
    })
  expect(plan("& 'C:\\Program Files\\codex.exe'")?.launchCommand).toContain('--profile')
  expect(plan('& codex; echo bad')).toBeNull()
})

it('refuses a cmd escape that consumes the separator before the profile flag', () => {
  expect(
    buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { codex: 'codex ^' },
      platform: 'win32',
      shell: 'cmd',
      sessionOptions: { profile: 'work' }
    })
  ).toBeNull()
})

it('tracks only effective parent shell changes to the exported Codex home', () => {
  const home = (change: string) =>
    codexCommandArgs(`export CODEX_HOME=/a; ${change}; codex --profile work`, 'posix')[0].codexHome
  expect(home('CODEX_HOME=/b')).toBe('/b')
  expect(home('unset CODEX_HOME')).toBe('')
  expect(home('unset -f CODEX_HOME')).toBe('/a')
  expect(home('unset -v CODEX_HOME')).toBe('')
  expect(home('export -n CODEX_HOME')).toBe('')
  expect(home('export -n CODEX_HOME=/b; CODEX_HOME=/c')).toBe('')
  expect(home('export -n CODEX_HOME=/b; export CODEX_HOME')).toBe('/b')
  expect(home('export -f CODEX_HOME')).toBe('/a')
  expect(home('export -x CODEX_HOME=/b')).toBe('/a')
  expect(home('export OTHER CODEX_HOME=/b')).toBe('/b')
  expect(home('true && export -n CODEX_HOME; CODEX_HOME=/c')).toBeNull()
  expect(
    codexCommandArgs('export HOME=/a; export -n HOME=/b; export HOME; codex', 'posix')[0].home
  ).toBe('/b')
  expect(
    codexCommandArgs('$env:CODEX_HOME = "C:/other"; codex --profile work', 'powershell')[0]
      .codexHome
  ).toBeNull()
  expect(
    codexCommandArgs("$env:HOME = 'C:/other'; codex --profile work", 'powershell', 'C:/codex')[0]
  ).toMatchObject({ codexHome: 'C:/codex', home: null })
  const line = 'CODEX_HOME=/b; codex --profile work'
  expect(codexCommandArgs(line, 'posix', '/a')[0].codexHome).toBe('/b')
  expect(codexCommandArgs(line, 'posix')[0].codexHome).toBe('')
  expect(home('unset CODEX_HOME; CODEX_HOME=/b; export CODEX_HOME')).toBe('/b')
  expect(home('false && export CODEX_HOME=/b')).toBeNull()
  expect(home('export CODEX_HOME=/b | cat')).toBe('/a')
  expect(home('export CODEX_HOME=/b & wait')).toBe('/a')
})

it('recognizes literal PowerShell and cmd home assignments', () => {
  expect(
    codexCommandArgs("$env:CODEX_HOME='C:/other'; codex --profile work", 'powershell')[0].codexHome
  ).toBe('C:/other')
  expect(
    codexCommandArgs('$env:CODEX_HOME="$env:OTHER"; codex --profile work', 'powershell')[0]
      .codexHome
  ).toBeNull()
  expect(
    codexCommandArgs(
      "$env:CODEX_HOME='C:/a'+$env:ORCA_TEST_SUFFIX+'b'; codex --profile work",
      'powershell'
    )[0].codexHome
  ).toBeNull()
  expect(
    codexCommandArgs(
      "$env:CODEX_HOME='C:/other' + '/profiles'; codex --profile work",
      'powershell'
    )[0].codexHome
  ).toBeNull()
  expect(
    codexCommandArgs('set "CODEX_HOME=C:/other" & codex --profile work', 'cmd', 'C:/inherited')[0]
      .codexHome
  ).toBe('C:/other')
  expect(
    codexCommandArgs(
      'set "CODEX_HOME=%USERPROFILE%\\codex" & codex --profile work',
      'cmd',
      'C:/inherited'
    )[0].codexHome
  ).toBeNull()
})

it('keeps AND-list and OR-list changes inside the background job', () => {
  for (const operator of ['&&', '||']) {
    const change = `export CODEX_HOME=/b ${operator} true`
    const line = `export CODEX_HOME=/a; ${change}`
    expect(codexCommandArgs(`${line} & codex -p work`, 'posix')[0].codexHome).toBe('/a')
    expect(codexCommandArgs(`${line}; codex -p work`, 'posix')[0].codexHome).toBe('/b')
  }
  const withCodex = 'export CODEX_HOME=/b && codex -p background & codex -p foreground'
  expect(codexCommandArgs(withCodex, 'posix', '/a').map(({ codexHome }) => codexHome)).toEqual([
    '/b',
    '/a'
  ])
})
