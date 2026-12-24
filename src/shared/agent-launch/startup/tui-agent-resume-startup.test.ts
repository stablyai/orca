import { expect, it } from 'vitest'
import { buildAgentStartupPlan } from './tui-agent-startup'
import { buildSleepingAgentLaunchConfig } from '../../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'

// Enter on Codex's update screen runs a global install and exits; a woken agent's first message is that Enter.
it('resumes Codex with its startup update screen off, from a recorded command too', () => {
  for (const agentCommand of [undefined, 'codex --dangerously-bypass-approvals-and-sandbox']) {
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-1' },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      agentCommand
    })
    expect(resumed!.launchCommand).toMatch(
      /check_for_update_on_startup=false'? '?resume'? '?thread-1'?$/
    )
  }
})

it("puts a Claude resume's own folder on the claude invocation, after a cd to its recorded folder", () => {
  const resumed = buildAgentResumeStartupPlan({
    agent: 'claude',
    providerSession: { key: 'session_id', id: 's-1', cwd: '/work/app' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    launchCwd: '/work',
    claudeResumeFolder: { kind: 'config-dir', configDir: '/home/me/.claude-a' },
    typedLineShell: 'zsh'
  })
  expect(resumed!.launchCommand).toBe(
    "cd '/work/app' && CLAUDE_CONFIG_DIR='/home/me/.claude-a' claude '--resume' 's-1'"
  )
  expect(resumed!.env).toEqual({ DISABLE_AUTOUPDATER: '1' })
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

it.each([
  ['darwin', 'posix'],
  ['win32', 'powershell'],
  ['win32', 'cmd']
] as const)(
  'applies inherited Codex model and effort over a recorded command on follow-up resume (%s, %s)',
  (platform, shell) => {
    const launched = buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: {},
      platform,
      shell,
      agentArgs: '--search',
      sessionOptions: { model: 'gpt-5.2-codex', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true
    })
    const recorded = buildSleepingAgentLaunchConfig(
      JSON.parse(JSON.stringify(launched!.launchConfig))
    )
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'saved-thread' },
      cmdOverrides: {},
      platform,
      shell,
      ...recorded,
      sessionOptions: { model: 'gpt-5.2-codex', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true,
      sessionOptionsOverrideRecordedCommand: true
    })
    const parsed = tokenizeStartupCommand(resumed!.launchCommand, shell)
    expect(parsed.ok && parsed.tokens).toEqual([
      'codex',
      ...(platform === 'darwin' ? ['-c', 'disable_paste_burst=true'] : []),
      '--search',
      '-m',
      'gpt-5.2-codex',
      '-c',
      'model_reasoning_effort=high',
      '-c',
      'check_for_update_on_startup=false',
      'resume',
      'saved-thread'
    ])
  }
)

it('applies inherited Claude model and effort over a recorded command without duplicating --model or --effort', () => {
  const launched = buildAgentStartupPlan({
    agent: 'claude',
    prompt: '',
    allowEmptyPromptLaunch: true,
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    agentArgs: '--dangerously-skip-permissions',
    sessionOptions: { model: 'opus', effort: 'high' },
    sessionOptionsOverrideAgentArgs: true
  })
  const recorded = buildSleepingAgentLaunchConfig(
    JSON.parse(JSON.stringify(launched!.launchConfig))
  )
  const resumed = buildAgentResumeStartupPlan({
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'saved-session', effort: 'medium' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...recorded,
    sessionOptions: { model: 'opus', effort: 'high' },
    sessionOptionsOverrideAgentArgs: true,
    sessionOptionsOverrideRecordedCommand: true
  })
  const parsed = tokenizeStartupCommand(resumed!.launchCommand, 'posix')
  expect(parsed.ok && parsed.tokens).toEqual([
    'claude',
    '--dangerously-skip-permissions',
    '--model',
    'opus',
    '--effort',
    'high',
    '--resume',
    'saved-session'
  ])
})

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

it('preserves verified Antigravity xhigh on follow-up, cold restart, and live switches', () => {
  const launched = buildAgentStartupPlan({
    agent: 'antigravity',
    prompt: '',
    allowEmptyPromptLaunch: true,
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' },
    sessionOptionsOverrideAgentArgs: true,
    acceptedEfforts: ['low', 'medium', 'high', 'xhigh']
  })
  const recorded = buildSleepingAgentLaunchConfig(
    JSON.parse(JSON.stringify(launched!.launchConfig))
  )
  const resumed = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'saved-conv' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...recorded,
    sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' },
    sessionOptionsOverrideAgentArgs: true,
    sessionOptionsOverrideRecordedCommand: true,
    acceptedEfforts: ['low', 'medium', 'high', 'xhigh']
  })
  const parsed = tokenizeStartupCommand(resumed!.launchCommand, 'posix')
  expect(parsed.ok && parsed.tokens).toEqual([
    'agy',
    '--model',
    'gemini-4-neon',
    '--effort',
    'xhigh',
    '--conversation',
    'saved-conv'
  ])
  expect(resumed!.launchConfig.agentCommand).toBe(
    "agy '--model' 'gemini-4-neon' '--effort' 'xhigh'"
  )

  // Cold restart without sessionOptions replays recorded --effort xhigh verbatim.
  const coldRestart = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'saved-conv' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...recorded
  })
  const coldTokens = tokenizeStartupCommand(coldRestart!.launchCommand, 'posix')
  expect(coldTokens.ok && coldTokens.tokens).toEqual([
    'agy',
    '--model',
    'gemini-4-neon',
    '--effort',
    'xhigh',
    '--conversation',
    'saved-conv'
  ])

  // Live hook model in the same family replaces --model and strips recorded --effort xhigh.
  const liveSwitched = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'saved-conv', model: 'gemini-4-neon-medium' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...recorded
  })
  const liveTokens = tokenizeStartupCommand(liveSwitched!.launchCommand, 'posix')
  expect(liveTokens.ok && liveTokens.tokens).toEqual([
    'agy',
    '--model',
    'gemini-4-neon-medium',
    '--conversation',
    'saved-conv'
  ])

  // Follow-up override with a dash-leveled model strips stale recorded --effort xhigh.
  const dashOverride = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'saved-conv' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...recorded,
    sessionOptions: { model: 'gemini-4-neon-low' },
    sessionOptionsOverrideAgentArgs: true,
    sessionOptionsOverrideRecordedCommand: true
  })
  const dashTokens = tokenizeStartupCommand(dashOverride!.launchCommand, 'posix')
  expect(dashTokens.ok && dashTokens.tokens).toEqual([
    'agy',
    '--model',
    'gemini-4-neon-low',
    '--conversation',
    'saved-conv'
  ])
})

it.each([
  ['darwin', 'posix', 'agy', []],
  ['win32', 'powershell', '"C:\\Program Files\\agy\\agy.exe"', ['&']],
  ['win32', 'cmd', '"C:\\Program Files\\agy\\agy.exe"', []]
] as const)(
  'preserves Antigravity launch effort and same-family live hook model on resume without conflicting --effort (%s, %s)',
  (platform, shell, bin, headPrefix) => {
    const expectedBin = bin.replace(/^"|"$/g, '')
    const launched = buildAgentStartupPlan({
      agent: 'antigravity',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { antigravity: bin },
      platform,
      shell,
      agentArgs: '--dangerously-skip-permissions --dir "my work"',
      sessionOptions: { model: 'gemini-helium', effort: 'low' },
      sessionOptionsOverrideAgentArgs: true
    })
    const recorded = buildSleepingAgentLaunchConfig(
      JSON.parse(JSON.stringify(launched!.launchConfig))
    )

    // Without live hook model, resume keeps both the launch model and effort.
    const fromLaunch = buildAgentResumeStartupPlan({
      agent: 'antigravity',
      providerSession: { key: 'conversation_id', id: 'conv-1' },
      cmdOverrides: {},
      platform,
      shell,
      ...recorded
    })
    const launchTokens = tokenizeStartupCommand(fromLaunch!.launchCommand, shell)
    expect(launchTokens.ok && launchTokens.tokens).toEqual([
      ...headPrefix,
      expectedBin,
      '--dangerously-skip-permissions',
      '--dir',
      'my work',
      '--model',
      'gemini-helium',
      '--effort',
      'low',
      '--conversation',
      'conv-1'
    ])

    // When hooks report a changed effort in the same family, resume replaces --model and strips --effort.
    const fromLive = buildAgentResumeStartupPlan({
      agent: 'antigravity',
      providerSession: { key: 'conversation_id', id: 'conv-1', model: 'gemini-helium-medium' },
      cmdOverrides: {},
      platform,
      shell,
      ...recorded
    })
    const liveTokens = tokenizeStartupCommand(fromLive!.launchCommand, shell)
    expect(liveTokens.ok && liveTokens.tokens).toEqual([
      ...headPrefix,
      expectedBin,
      '--dangerously-skip-permissions',
      '--dir',
      'my work',
      '--model',
      'gemini-helium-medium',
      '--conversation',
      'conv-1'
    ])

    // Follow-up override with a dash-leveled model strips stale recorded --effort.
    const overridden = buildAgentResumeStartupPlan({
      agent: 'antigravity',
      providerSession: { key: 'conversation_id', id: 'conv-1', model: 'gemini-helium-medium' },
      cmdOverrides: {},
      platform,
      shell,
      ...recorded,
      sessionOptions: { model: 'gemini-helium-low' },
      sessionOptionsOverrideAgentArgs: true,
      sessionOptionsOverrideRecordedCommand: true
    })
    const overrideTokens = tokenizeStartupCommand(overridden!.launchCommand, shell)
    expect(overrideTokens.ok && overrideTokens.tokens).toEqual([
      ...headPrefix,
      expectedBin,
      '--dangerously-skip-permissions',
      '--dir',
      'my work',
      '--model',
      'gemini-helium-low',
      '--conversation',
      'conv-1'
    ])
  }
)

it('keeps recorded Antigravity model/effort for bare launches, orchestrators, gateway :level ids, pinned --effort overrides, and explicit launchPreferences', () => {
  const resumeTokens = (
    id: string,
    liveModel: string,
    extra: Partial<Parameters<typeof buildAgentResumeStartupPlan>[0]>
  ) => {
    const plan = buildAgentResumeStartupPlan({
      agent: 'antigravity',
      providerSession: { key: 'conversation_id', id, model: liveModel },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      ...extra
    })
    const parsed = tokenizeStartupCommand(plan!.launchCommand, 'posix')
    return parsed.ok && parsed.tokens
  }
  const launchRecorded = (sessionOptions?: Record<string, string>) =>
    buildSleepingAgentLaunchConfig(
      JSON.parse(
        JSON.stringify(
          buildAgentStartupPlan({
            agent: 'antigravity',
            prompt: '',
            allowEmptyPromptLaunch: true,
            cmdOverrides: {},
            platform: 'linux',
            shell: 'posix',
            ...(sessionOptions ? { sessionOptions, sessionOptionsOverrideAgentArgs: true } : {})
          })!.launchConfig
        )
      )
    )

  // Bare launch, orchestrator, and gateway :level id keep their recorded launch flags.
  expect(resumeTokens('conv-bare', 'gemini-4-neon-high', launchRecorded())).toEqual([
    'agy',
    '--conversation',
    'conv-bare'
  ])
  expect(
    resumeTokens(
      'conv-orch',
      'gemini-4-neon-high',
      launchRecorded({ model: 'gemini-pro-orchestrator' })
    )
  ).toEqual(['agy', '--model', 'gemini-pro-orchestrator', '--conversation', 'conv-orch'])
  expect(
    resumeTokens(
      'conv-gw',
      'gateway/model:low',
      launchRecorded({ model: 'gateway/model:low', effort: 'high' })
    )
  ).toEqual([
    'agy',
    '--model',
    'gateway/model:low',
    '--effort',
    'high',
    '--conversation',
    'conv-gw'
  ])

  // Pinned --effort override falls back cleanly; explicit launchPreferences without recorded command are kept.
  expect(
    resumeTokens('conv-pin', 'gemini-helium-low', {
      cmdOverrides: { antigravity: 'agy --effort high' },
      agentCommand: 'agy --effort high --model gemini-helium'
    })
  ).toEqual(['agy', '--effort', 'high', '--model', 'gemini-helium', '--conversation', 'conv-pin'])
  expect(
    resumeTokens('conv-prefs', 'gemini-helium-medium', {
      agentArgs: '--model gemini-helium',
      sessionOptions: { model: 'gemini-helium', effort: 'high' },
      sessionOptionsOverrideAgentArgs: true
    })
  ).toEqual(['agy', '--model', 'gemini-helium', '--effort', 'high', '--conversation', 'conv-prefs'])
})
