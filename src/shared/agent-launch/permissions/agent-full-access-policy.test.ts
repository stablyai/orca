import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TUI_AGENT_CONFIG, isTuiAgent } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'
import { resolveAgentStartupPlanInputs } from '../startup/agent-startup-plan-inputs'
import { buildAgentResumeStartupPlan } from '../startup/tui-agent-resume-startup'
import { buildAgentStartupPlan } from '../startup/tui-agent-startup'
import {
  withoutBlockedFullAccessSpawn,
  withoutBlockedFullAccessWords,
  withoutFullAccessArgs,
  withoutFullAccessCommand
} from './agent-full-access-args'
import { setAgentFullAccessPolicy } from './agent-full-access-policy'
import type { AgentPermissionChoice } from './tui-agent-permission-choice'
import { YOLO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ENV } from './tui-agent-permissions'

const AGENTS = Object.keys(TUI_AGENT_CONFIG).filter(isTuiAgent)

/** Orca quotes each token, which would hide a two-word flag from a plain text search. */
const unquoted = (text: string | undefined) => (text ?? '').replaceAll("'", '').replaceAll('"', '')

function launch(
  agent: TuiAgent,
  permission: AgentPermissionChoice,
  extra: { args?: string; command?: string; prompt?: string } = {}
) {
  const plan = buildAgentStartupPlan({
    ...resolveAgentStartupPlanInputs({
      agent,
      settings: {
        agentPermissionDefault: permission,
        ...(extra.args ? { agentDefaultArgs: { [agent]: extra.args } } : {}),
        ...(extra.command ? { agentCmdOverrides: { [agent]: extra.command } } : {})
      },
      platform: 'darwin',
      isRemote: false,
      shell: 'posix'
    }),
    prompt: extra.prompt ?? '',
    allowEmptyPromptLaunch: true
  })
  if (!plan) {
    throw new Error(`no plan for ${agent}`)
  }
  return plan
}

describe('a team that blocks full access', () => {
  beforeEach(() => setAgentFullAccessPolicy(() => true))
  afterEach(() => setAgentFullAccessPolicy(() => false))

  it('starts every agent without its bypass flag or variable', () => {
    for (const agent of AGENTS) {
      const plan = launch(agent, 'full-access')
      const bypass = YOLO_TUI_AGENT_ARGS[agent]
      if (bypass) {
        expect(unquoted(plan.launchCommand), agent).not.toContain(unquoted(bypass))
        expect(unquoted(plan.launchConfig.agentArgs), agent).not.toContain(unquoted(bypass))
      }
      for (const [name, value] of Object.entries(YOLO_TUI_AGENT_ENV[agent] ?? {})) {
        expect(plan.env?.[name], agent).not.toBe(value)
      }
    }
  })

  it('drops flags typed into Arguments or the command, and keeps the rest', () => {
    expect(
      unquoted(
        launch('claude', 'own', { args: '--model opus --dangerously-skip-permissions --verbose' })
          .launchCommand
      )
    ).toBe('claude --model opus --verbose')
    expect(
      launch('codex', 'own', { command: 'codex --yolo -m gpt', args: '-s danger-full-access' })
        .launchCommand
    ).not.toMatch(/yolo|danger/)
    expect(unquoted(launch('opencode', 'own', { args: '--continue --auto' }).launchCommand)).toBe(
      'opencode --continue'
    )
  })

  it('keeps a prompt that mentions a flag', () => {
    expect(
      launch('claude', 'full-access', { prompt: 'explain --dangerously-skip-permissions' })
        .launchCommand
    ).toContain("'explain --dangerously-skip-permissions'")
  })

  it('resumes a session recorded with the flag without it', () => {
    const plan = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: '0b0c5f3e-6f0a-4b8e-9d5a-1f2e3d4c5b6a' },
      cmdOverrides: {},
      platform: 'darwin',
      agentCommand: 'claude --dangerously-skip-permissions --model opus',
      agentArgs: '--dangerously-skip-permissions --model opus'
    })
    expect(plan?.launchCommand).toContain('--resume')
    expect(unquoted(plan?.launchCommand)).toContain('--model opus')
    expect(plan?.launchCommand).not.toContain('dangerously')
    expect(JSON.stringify(plan?.launchConfig)).not.toContain('dangerously')
  })

  it.each([
    ['--dangerously-bypass-approvals-and-sandbox', ['-a on-request', '-s read-only']],
    ['-a never -s danger-full-access', ['-s read-only', '-a never']],
    ['-a on-request -s read-only -c approvals_reviewer=user', ['-a on-request', '-s read-only']],
    ['', ['-a on-request', '-s read-only']],
    ['--approve-for-me', []]
  ])(
    'resumes Codex recorded with "%s" naming a permission, or it would restore full access',
    (args, named) => {
      const plan = buildAgentResumeStartupPlan({
        agent: 'codex',
        providerSession: { key: 'session_id', id: 'abc' },
        cmdOverrides: {},
        platform: 'darwin',
        agentCommand: `codex ${args}`,
        agentArgs: args
      })
      const command = unquoted(plan?.launchCommand)
      expect((command.match(/ -[as] \S+/g) ?? []).map((arg) => arg.trim())).toEqual(named)
      expect(command.includes('--approve-for-me')).toBe(args === '--approve-for-me')
      expect(command).not.toMatch(/dangerously-bypass|danger-full-access/)
    }
  )

  it('cleans a command composed before the rule was known', () => {
    const spawn = withoutBlockedFullAccessSpawn(
      { command: "claude --dangerously-skip-permissions 'fix it'", env: { A: '1' } },
      { agent: 'claude', platform: 'darwin', shell: 'posix' }
    )
    expect(spawn).toEqual({ command: "claude 'fix it'", env: { A: '1' } })
  })
})

describe('withoutFullAccessArgs', () => {
  it.each<[TuiAgent, string, string]>([
    ['claude', '--permission-mode=bypassPermissions -c', '-c'],
    ['claude', '--permission-mode acceptEdits', '--permission-mode acceptEdits'],
    [
      'claude',
      "--append-system-prompt '--yolo is fine'",
      "--append-system-prompt '--yolo is fine'"
    ],
    ['codex', '-c sandbox_mode="danger-full-access" --search', '--search'],
    ['codex', '--approve-for-me', '--approve-for-me'],
    ['opencode', '--continue --auto', '--continue'],
    ['opencode', '--yolo --model opencode/glm', '--model opencode/glm'],
    ['opencode', '--auto -- --auto', '-- --auto'],
    ['opencode', '-- --auto', '-- --auto'],
    ['opencode', '--auto=yes --yolo=on --dangerously-skip-permissions=y', ''],
    ['opencode', '--auto=1 --continue', '--continue'],
    ['opencode', '--auto=false', '--auto=false'],
    ['opencode2', '--standalone --auto', '--standalone'],
    ['opencode2', '--yolo --dangerously-skip-permissions --continue', '--continue'],
    ['cursor', '-f --model x', '--model x'],
    ['kimi', '--yolo', '--yolo'],
    [
      'mistral-vibe',
      '--yolo --auto-approve --approval-policy auto-approve --approval-policy smart-approve',
      '--approval-policy smart-approve'
    ],
    ['claude', '-- --dangerously-skip-permissions', '-- --dangerously-skip-permissions'],
    ['qoder', '--permission-mode bypass_permissions --model q', '--model q'],
    ['qoder-cn', '--permission-mode=Bypass-Permissions --permission-mode YOLO', ''],
    ['qoder', '--YOLO --yolo=true --Permission-Mode=yolo --DANGEROUSLY-SKIP-PERMISSIONS', ''],
    [
      'qoder',
      '--permission-mode accept_edits --permission-mode=dont_ask --yolo=false --model yolo -- --yolo',
      '--permission-mode accept_edits --permission-mode=dont_ask --yolo=false --model yolo -- --yolo'
    ]
  ])('%s: %s', (agent, text, expected) => {
    expect(withoutFullAccessArgs(agent, text, 'posix')).toBe(expected)
  })
})

describe('withoutFullAccessCommand', () => {
  it.each<[TuiAgent, string, string]>([
    ['claude', 'mise exec -- claude --dangerously-skip-permissions', 'mise exec -- claude'],
    [
      'claude',
      "claude --append-system-prompt '--dangerously-skip-permissions'",
      "claude --append-system-prompt '--dangerously-skip-permissions'"
    ],
    [
      'claude',
      "claude -- '--dangerously-skip-permissions'",
      "claude -- '--dangerously-skip-permissions'"
    ],
    ['codex', 'npx -- @openai/codex --yolo', 'npx -- @openai/codex'],
    [
      'codex',
      'codex resume abc',
      'codex -a on-request -s read-only -c approvals_reviewer=user resume abc'
    ],
    [
      'codex',
      'npx @openai/codex --yolo resume abc',
      'npx @openai/codex -a on-request -s read-only -c approvals_reviewer=user resume abc'
    ],
    [
      'claude',
      "claude --append-system-prompt '--' --dangerously-skip-permissions",
      "claude --append-system-prompt '--'"
    ],
    [
      'codex',
      'codex resume abc -- --sandbox',
      'codex -a on-request -s read-only -c approvals_reviewer=user resume abc -- --sandbox'
    ],
    [
      'codex',
      'codex resume abc -s workspace-write -- go',
      'codex resume abc -s workspace-write -- go'
    ],
    [
      'codex',
      "codex -c 'sandbox_mode=read-only' resume abc",
      "codex -c 'sandbox_mode=read-only' resume abc"
    ],
    [
      'codex',
      'codex --config=sandbox_mode=workspace-write resume abc',
      'codex --config=sandbox_mode=workspace-write resume abc'
    ],
    [
      'codex',
      'codex -c=sandbox_mode=workspace-write resume abc',
      'codex -c=sandbox_mode=workspace-write resume abc'
    ],
    [
      'codex',
      'codex fork abc -csandbox_mode=workspace-write',
      'codex fork abc -csandbox_mode=workspace-write'
    ],
    [
      'codex',
      'codex --config=approval_policy=never resume abc',
      'codex -s read-only --config=approval_policy=never resume abc'
    ],
    ['codex', 'codex -- resume', 'codex -- resume'],
    ['kiro', 'kiro-cli chat -a', 'kiro-cli chat'],
    ['devin', 'devin --permission-mode dangerous', 'devin'],
    ['copilot', 'copilot --allow-all-paths --allow-all-urls --model x', 'copilot --model x'],
    ['goose', 'GOOSE_MODE=auto goose session', 'goose session'],
    ['goose', 'env GOOSE_MODE=auto goose session', 'env goose session'],
    ['goose', 'GOOSE_MODE=approve goose session', 'GOOSE_MODE=approve goose session'],
    ['opencode', 'opencode --continue --auto', 'opencode --continue'],
    ['opencode', 'opencode --yolo --model opencode/glm', 'opencode --model opencode/glm'],
    ['opencode', 'opencode --auto -- --auto', 'opencode -- --auto'],
    ['opencode2', 'opencode2 --standalone --auto', 'opencode2 --standalone'],
    ['codex', "codex 'resume the work'", "codex 'resume the work'"],
    ['qoder', "qodercli --YOLO -p 'use --yolo'", "qodercli -p 'use --yolo'"]
  ])('%s: %s', (agent, command, expected) => {
    expect(unquoted(withoutFullAccessCommand(agent, command, 'posix'))).toBe(unquoted(expected))
  })

  // Codex runs each of these with full access.
  it.each([
    `"sandbox_mode='''danger-full-access'''"`,
    String.raw`'sandbox_mode="danger\u002dfull-access"'`,
    `'sandbox_mode=danger-full-access '`,
    `'sandbox_mode="danger-full-access" # x'`,
    `sandbox_mode=workspace-write -c 'default_permissions=":danger-full-access"'`
  ])('keeps a codex resume read-only with %s', (entry) => {
    for (const flag of ['--config=', '-c=', '-c', '-c ']) {
      for (const args of [`${flag}${entry} resume abc`, `fork abc ${flag}${entry}`]) {
        expect(unquoted(withoutFullAccessCommand('codex', `codex ${args}`, 'posix'))).toBe(
          unquoted(`codex -a on-request -s read-only -c approvals_reviewer=user ${args}`)
        )
      }
    }
  })
})

describe('separate words of a launch', () => {
  afterEach(() => setAgentFullAccessPolicy(() => false))

  it('drops the flags only while the rule is on, direct or behind a wrapper', () => {
    const words = ['--dangerously-skip-permissions', '--model', 'opus']
    expect(withoutBlockedFullAccessWords('claude', words, 'claude')).toEqual(words)
    setAgentFullAccessPolicy(() => true)
    expect(withoutBlockedFullAccessWords('claude', words, '/opt/bin/claude')).toEqual([
      '--model',
      'opus'
    ])
    expect(withoutBlockedFullAccessWords('claude', words)).toEqual(['--model', 'opus'])
    expect(
      withoutBlockedFullAccessWords('claude', ['exec', '--', 'claude', ...words], 'mise')
    ).toEqual(['exec', '--', 'claude', '--model', 'opus'])
    // A folder named after the agent is not the agent.
    expect(
      withoutBlockedFullAccessWords(
        'claude',
        ['--dangerously-skip-permissions', '--add-dir', 'claude'],
        'my-claude'
      )
    ).toEqual(['--add-dir', 'claude'])
    // A wrapper's own option value that is named like the agent.
    expect(
      withoutBlockedFullAccessWords('claude', ['-u', 'claude', '--', 'claude', ...words], 'env')
    ).toEqual(['-u', 'claude', '--', 'claude', '--model', 'opus'])
    expect(
      withoutBlockedFullAccessWords('opencode', ['--continue', '--auto', '--model', 'opencode/glm'])
    ).toEqual(['--continue', '--model', 'opencode/glm'])
  })
})
