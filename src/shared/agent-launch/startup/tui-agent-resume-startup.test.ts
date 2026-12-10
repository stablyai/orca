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

it('preserves Codex full-access only when preserveRecordedPermissions is set and recorded at launch', () => {
  for (const launch of [
    { agentArgs: '--dangerously-bypass-approvals-and-sandbox' },
    { agentCommand: 'codex --dangerously-bypass-approvals-and-sandbox' }
  ]) {
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-full' },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      ...launch,
      preserveRecordedPermissions: true
    })
    const parsed = tokenizeStartupCommand(resumed!.launchCommand, 'posix')
    expect(parsed.ok && parsed.tokens).toContain('--dangerously-bypass-approvals-and-sandbox')
  }

  for (const launch of [{}, { agentArgs: '' }, { agentArgs: '--model gpt-5.4' }]) {
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-ask' },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      ...launch,
      preserveRecordedPermissions: true
    })
    const parsed = tokenizeStartupCommand(resumed!.launchCommand, 'posix')
    expect(parsed.ok && parsed.tokens).not.toContain('--dangerously-bypass-approvals-and-sandbox')
  }
})
