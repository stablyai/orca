import { expect, it } from 'vitest'
import { buildAiVaultLocalResumeStartup } from '../../ai-vault/resume/ai-vault-resume-startup'
import { buildAgentStartupPlan } from './tui-agent-startup'
import { buildSleepingAgentLaunchConfig } from '../../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { buildAgentResumeLaunchCommand } from './agent-resume-launch-command'

it.each([
  '--session-id 8c0c939d-45ed-42e0-9869-c09131cf717a',
  '--continue --fork-session --session-id=8c0c939d-45ed-42e0-9869-c09131cf717a',
  '--resume parent --fork-session'
])('restores the saved Claude conversation after launching with %s', (agentArgs) => {
  const launch = { agent: 'claude', platform: 'linux', cmdOverrides: {} } as const
  const launched = buildAgentStartupPlan({
    ...launch,
    prompt: '',
    allowEmptyPromptLaunch: true,
    agentArgs
  })
  const resumed = buildAgentResumeStartupPlan({
    ...launch,
    ...launched!.launchConfig,
    providerSession: { key: 'session_id', id: '8c0c939d-45ed-42e0-9869-c09131cf717a' }
  })
  const parsed = tokenizeStartupCommand(resumed!.launchCommand, 'posix')
  expect(parsed.ok && parsed.tokens).toEqual([
    'claude',
    '--resume',
    '8c0c939d-45ed-42e0-9869-c09131cf717a'
  ])
})

it('restores the saved Codex conversation after launching with resume --last', () => {
  // Why: a saved `resume --last` stayed in front of `resume <id>`, so Codex could not open the chosen conversation.
  const launch = { agent: 'codex', platform: 'linux', cmdOverrides: {} } as const
  const launched = buildAgentStartupPlan({
    ...launch,
    prompt: '',
    allowEmptyPromptLaunch: true,
    agentArgs: '--no-alt-screen resume --last'
  })
  const recorded = buildSleepingAgentLaunchConfig(
    JSON.parse(JSON.stringify(launched!.launchConfig))
  )
  const resumed = buildAgentResumeStartupPlan({
    ...launch,
    ...recorded,
    providerSession: { key: 'session_id', id: '8c0c939d-45ed-42e0-9869-c09131cf717a' }
  })
  const parsed = tokenizeStartupCommand(resumed!.launchCommand, 'posix')
  expect(parsed.ok && parsed.tokens).toEqual([
    'codex',
    '--no-alt-screen',
    '-c',
    'disable_paste_burst=true',
    '-c',
    'check_for_update_on_startup=false',
    'resume',
    '8c0c939d-45ed-42e0-9869-c09131cf717a'
  ])
})

it('copies from History under a default --fork-session, then restores that copy', () => {
  const history = buildAiVaultLocalResumeStartup({
    session: { agent: 'claude', sessionId: 'open-elsewhere', cwd: null, codexHome: null },
    host: { platform: 'linux', codexHome: null, liveShell: 'posix' },
    settings: { agentDefaultArgs: { claude: '--fork-session' } },
    embedCwd: false
  })
  expect(history.command).toBe("claude '--fork-session' '--resume' 'open-elsewhere'")
  const restored = buildAgentResumeStartupPlan({
    agent: 'claude',
    platform: 'linux',
    cmdOverrides: {},
    ...history.launchConfig,
    providerSession: { key: 'session_id', id: 'copy' }
  })
  expect(restored!.launchCommand).toBe("claude '--resume' 'copy'")
})

it('keeps Claude option values and prompt text while making one explicit fork', () => {
  const fork = buildAgentResumeStartupPlan({
    agent: 'claude',
    platform: 'linux',
    cmdOverrides: {},
    agentCommand: 'claude --name --fork-session --continue --fork-session -- --session-id',
    providerSession: { key: 'session_id', id: 'parent' },
    fork: true
  })
  const parsed = tokenizeStartupCommand(fork!.launchCommand, 'posix')
  expect(parsed.ok && parsed.tokens).toEqual([
    'claude',
    '--name',
    '--fork-session',
    '--resume',
    'parent',
    '--fork-session',
    '--',
    '--session-id'
  ])
})

it.each([
  ['darwin', 'posix'],
  ['win32', 'powershell'],
  ['win32', 'cmd']
] as const)(
  'replays the persisted Claude launch model after the picker changes (%s, %s)',
  (platform, shell) => {
    const launched = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: {},
      platform,
      shell,
      sessionOptions: { model: 'launch-model' },
      sessionOptionsOverrideAgentArgs: true
    })
    const recorded = buildSleepingAgentLaunchConfig(
      JSON.parse(JSON.stringify(launched!.launchConfig))
    )
    const resumed = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'saved-session' },
      cmdOverrides: {},
      platform,
      shell,
      ...recorded,
      sessionOptions: { model: 'later-picker-model' },
      sessionOptionsOverrideAgentArgs: true
    })
    const parsed = tokenizeStartupCommand(resumed!.launchCommand, shell)
    expect(parsed.ok && parsed.tokens).toEqual([
      'claude',
      '--model',
      'launch-model',
      '--resume',
      'saved-session'
    ])
  }
)

it('launches and resumes a GJC catalog preset without treating the preset ID as a model', () => {
  const launch = {
    agent: 'gajae-code',
    platform: 'linux',
    shell: 'posix',
    cmdOverrides: {}
  } as const
  const started = buildAgentStartupPlan({
    ...launch,
    prompt: '',
    allowEmptyPromptLaunch: true,
    agentArgs: "--model team/plain --mpreset=old -- --model 'literal prompt'",
    sessionOptions: { model: 'gajae-code/gajae-code/팀 기본' },
    sessionOptionsOverrideAgentArgs: true
  })!
  expect(tokenizeStartupCommand(started.launchCommand, 'posix')).toMatchObject({
    tokens: ['gjc', '--mpreset', 'gajae-code/팀 기본', '--', '--model', 'literal prompt']
  })
  const resumed = buildAgentResumeStartupPlan({
    ...launch,
    ...started.launchConfig,
    providerSession: { key: 'session_id', id: 'saved-session' },
    sessionOptions: { model: 'team/other' }
  })!
  expect(tokenizeStartupCommand(resumed.launchCommand, 'posix')).toMatchObject({
    tokens: [
      'gjc',
      '--mpreset',
      'gajae-code/팀 기본',
      '--resume',
      'saved-session',
      '--',
      '--model',
      'literal prompt'
    ]
  })
})

it.each([
  ['env gjc --', "env gjc '--resume' 'saved-session' --"],
  ['env -- gjc --', "env -- gjc '--resume' 'saved-session' --"],
  ['env -u FOO gjc --', "env -u FOO gjc '--resume' 'saved-session' --"],
  ['env -u FOO -- gjc --', "env -u FOO -- gjc '--resume' 'saved-session' --"],
  ['env -u FOO -i gjc --', "env -u FOO -i gjc '--resume' 'saved-session' --"]
])(
  'keeps a GJC resume selector before the option terminator behind %s',
  (baseCommand, expected) => {
    expect(
      buildAgentResumeLaunchCommand(
        'gajae-code',
        baseCommand,
        ['gjc', '--resume', 'saved-session'],
        'posix'
      )
    ).toBe(expected)
  }
)

it("records a Claude fork's parent and replays it when the fork's own id resumes (#72389)", () => {
  const forked = buildAgentResumeStartupPlan({
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'parent-1' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    fork: true
  })
  const recorded = buildSleepingAgentLaunchConfig(JSON.parse(JSON.stringify(forked!.launchConfig)))
  const resumed = buildAgentResumeStartupPlan({
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'fork-1' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...recorded
  })
  expect(resumed!.launchConfig.forkParentSessionId).toBe('parent-1')
})
