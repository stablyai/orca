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

it('keeps recorded Antigravity model/effort for bare launches, orchestrators, gateway :level ids, and pinned --effort overrides', () => {
  // Bare launch (no recorded --model): live worker modelName must not pin a concrete model.
  const bare = buildAgentStartupPlan({
    agent: 'antigravity',
    prompt: '',
    allowEmptyPromptLaunch: true,
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix'
  })
  const resumedBare = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'conv-bare', model: 'gemini-4-neon-high' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...buildSleepingAgentLaunchConfig(JSON.parse(JSON.stringify(bare!.launchConfig)))
  })
  const bareTokens = tokenizeStartupCommand(resumedBare!.launchCommand, 'posix')
  expect(bareTokens.ok && bareTokens.tokens).toEqual(['agy', '--conversation', 'conv-bare'])

  // Orchestrator launch: delegated worker modelName from another family must not replace it.
  const orchestrator = buildAgentStartupPlan({
    agent: 'antigravity',
    prompt: '',
    allowEmptyPromptLaunch: true,
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    sessionOptions: { model: 'gemini-pro-orchestrator' },
    sessionOptionsOverrideAgentArgs: true
  })
  const resumedOrch = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'conv-orch', model: 'gemini-4-neon-high' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...buildSleepingAgentLaunchConfig(JSON.parse(JSON.stringify(orchestrator!.launchConfig)))
  })
  const orchTokens = tokenizeStartupCommand(resumedOrch!.launchCommand, 'posix')
  expect(orchTokens.ok && orchTokens.tokens).toEqual([
    'agy',
    '--model',
    'gemini-pro-orchestrator',
    '--conversation',
    'conv-orch'
  ])

  // Gateway :level id or unleveled live model must keep the recorded --effort.
  const gateway = buildAgentStartupPlan({
    agent: 'antigravity',
    prompt: '',
    allowEmptyPromptLaunch: true,
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    sessionOptions: { model: 'gateway/model:low', effort: 'high' },
    sessionOptionsOverrideAgentArgs: true
  })
  const resumedGateway = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'conv-gw', model: 'gateway/model:low' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    ...buildSleepingAgentLaunchConfig(JSON.parse(JSON.stringify(gateway!.launchConfig)))
  })
  const gwTokens = tokenizeStartupCommand(resumedGateway!.launchCommand, 'posix')
  expect(gwTokens.ok && gwTokens.tokens).toEqual([
    'agy',
    '--model',
    'gateway/model:low',
    '--effort',
    'high',
    '--conversation',
    'conv-gw'
  ])

  // A command override pinning --effort falls back cleanly instead of emitting conflicting --effort + leveled --model.
  const pinnedEffort = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'conv-pin', model: 'gemini-helium-low' },
    cmdOverrides: { antigravity: 'agy --effort high' },
    platform: 'linux',
    shell: 'posix',
    agentCommand: 'agy --effort high --model gemini-helium'
  })
  const pinnedTokens = tokenizeStartupCommand(pinnedEffort!.launchCommand, 'posix')
  expect(pinnedTokens.ok && pinnedTokens.tokens).toEqual([
    'agy',
    '--effort',
    'high',
    '--model',
    'gemini-helium',
    '--conversation',
    'conv-pin'
  ])

  // Explicit caller sessionOptions with no recorded command (e.g. ensureAgentSession launchPreferences) are not dropped by live modelName.
  const explicitLaunchPrefs = buildAgentResumeStartupPlan({
    agent: 'antigravity',
    providerSession: { key: 'conversation_id', id: 'conv-prefs', model: 'gemini-helium-medium' },
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    agentArgs: '--model gemini-helium',
    sessionOptions: { model: 'gemini-helium', effort: 'high' },
    sessionOptionsOverrideAgentArgs: true
  })
  const prefsTokens = tokenizeStartupCommand(explicitLaunchPrefs!.launchCommand, 'posix')
  expect(prefsTokens.ok && prefsTokens.tokens).toEqual([
    'agy',
    '--model',
    'gemini-helium',
    '--effort',
    'high',
    '--conversation',
    'conv-prefs'
  ])
})
