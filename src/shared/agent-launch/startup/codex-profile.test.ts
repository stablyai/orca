import { expect, it } from 'vitest'
import { buildAgentStartupPlan } from './tui-agent-startup'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { buildSleepingAgentLaunchConfig } from '../../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { codexProfileNameFromFileName } from './codex-profile'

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
  // A compound line could hand an already named profile to another program.
  expect(plan('codex --search && echo', '--profile local')).toBeNull()
  expect(plan('codex --profile local ; codex')).toBeNull()
  expect(plan('codex --profile local', '--profile=local')!.launchCommand).not.toMatch(/'--profile'/)
})
