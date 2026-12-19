import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { getAgentForkArgv, getAgentResumeArgv } from '../startup/agent-resume-argv'
import { resumeRecordFromStatus } from '../../agent-session/lifecycle/resume/agent-resume-record-from-status'
import { buildClaudeSideChatSettings, buildClaudeSideChatStartup } from './claude-side-chat'
import { buildSideChatStartup } from './side-chat-startup'
import type { SideChatLaunch } from './side-chat'

const commandOf = (launch: SideChatLaunch | null): string | undefined =>
  launch && 'command' in launch ? launch.command : undefined

// Resuming, hibernating or forking a side chat would bring back a fork the user discarded.
describe('side chat sessions are never resumed, hibernated or forked', () => {
  it.each([
    ['claude', { key: 'session_id', id: '05ca51de-0d3b-8c5e-8f6a-1b2c3d4e5f60' }],
    [
      'omp',
      {
        key: 'session_id',
        id: '01a1c5b5',
        transcriptPath: '/home/u/.omp/agent/sessions/p/.orca-side-chats/side-1/s.jsonl'
      }
    ]
  ] as const)('%s', (agentType, providerSession) => {
    expect(getAgentResumeArgv(agentType, providerSession)).toBeNull()
    expect(getAgentForkArgv(agentType, providerSession)).toBeNull()
    expect(
      resumeRecordFromStatus({
        entry: {
          paneKey: 'tab:leaf',
          agentType,
          state: 'done',
          prompt: 'why?',
          updatedAt: 1,
          providerSession
        },
        worktreeId: 'wt',
        capturedAt: 1
      })
    ).toBeNull()
  })
})

it.skipIf(process.platform === 'win32')(
  "Claude's side chat writes no transcript and its boundary hook prints JSON Claude can parse",
  () => {
    const settings = JSON.parse(buildClaudeSideChatSettings())
    expect(settings.env).toEqual({ CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1' })
    const [hook] = settings.hooks.SessionStart
    expect(hook.matcher).toBe('fork')
    const output = execFileSync('sh', ['-c', hook.hooks[0].command], { encoding: 'utf8' })
    expect(JSON.parse(output).hookSpecificOutput).toMatchObject({
      hookEventName: 'SessionStart',
      additionalContext: expect.stringContaining('Side conversation boundary.')
    })
  }
)

// OMP takes the profile only from the flag, so a named-profile parent would fork into the default store.
it('forks a named-profile omp parent under that profile', () => {
  const parentPath = '/home/u/.omp/profiles/work/agent/sessions/p/s.jsonl'
  const startup = buildSideChatStartup({
    parent: {
      agentType: 'omp',
      providerSession: { key: 'session_id', id: '01a1c093', transcriptPath: parentPath },
      model: 'anthropic/claude',
      prompt: 'fix the build'
    },
    launchConfig: undefined,
    sideChatId: 'side-1',
    host: { platform: 'linux', liveShell: undefined },
    settings: null
  })
  expect(commandOf(startup)).toBe(
    `omp '--profile' 'work' '--fork' '${parentPath}' '--session-dir' '/home/u/.omp/profiles/work/agent/sessions/p/.orca-side-chats/side-1'`
  )
})

// A side chat that ran with more permission than its parent would act where the user restricted it.
describe('a Claude side chat never gets more permission than its parent', () => {
  const claudeFork = (
    permissionMode: string | undefined,
    agentArgs: string | undefined,
    agentCommand?: string,
    claudeOverride?: string
  ): SideChatLaunch | null =>
    buildClaudeSideChatStartup({
      parentSession: {
        key: 'session_id',
        id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
        ...(permissionMode ? { permissionMode } : {})
      },
      launchConfig: agentArgs === undefined ? undefined : { agentArgs, agentEnv: {}, agentCommand },
      sideSessionId: '05ca51de-0d3b-8c5e-8f6a-1b2c3d4e5f60',
      host: { platform: 'linux', liveShell: undefined },
      // No saved settings: new terminals default to full access, which a parent may not have.
      settings: claudeOverride ? { agentCmdOverrides: { claude: claudeOverride } } : null
    })

  it.each([
    ['a parent launched without bypass', undefined, ''],
    ['a parent with no recorded launch', undefined, undefined],
    ['a bypass launch the user moved to plan', 'plan', '--dangerously-skip-permissions'],
    [
      'a bypass launch the user moved to the default mode',
      'default',
      '--dangerously-skip-permissions'
    ]
  ])('%s', (_label, permissionMode, agentArgs) => {
    const command = commandOf(claudeFork(permissionMode, agentArgs))
    expect(command).toContain("'--fork-session'")
    expect(command).not.toContain('--dangerously-skip-permissions')
    expect(command).not.toContain("'bypassPermissions'")
  })

  // An explicit mode outranks permissions.defaultMode, which could otherwise be wider than `default`.
  it.each(['plan', 'default'])('passes the live %s mode explicitly', (mode) => {
    expect(commandOf(claudeFork(mode, '--dangerously-skip-permissions'))).toContain(
      `'--permission-mode' '${mode}'`
    )
  })

  it.each([
    ['--dangerously-skip-permissions', 'default'],
    ['--allow-dangerously-skip-permissions', 'default'],
    ['--permission-mode bypassPermissions', 'plan'],
    ['--permission-mode=bypassPermissions', 'acceptEdits']
  ])('drops %s from a recorded command while the parent runs in %s', (flag, mode) => {
    const command = commandOf(claudeFork(mode, '', `claude --model opus ${flag} --verbose`))
    expect(command).toContain("claude --model opus --verbose '--resume'")
    expect(command).toContain(`'--permission-mode' '${mode}'`)
    expect(command).not.toContain('dangerously')
    expect(command).not.toContain('bypassPermissions')
  })

  it.each([
    ['a flag inside a wrapper script', "sh -c 'claude --dangerously-skip-permissions'"],
    ['an expansion among its options', 'claude $CLAUDE_FLAGS'],
    ['a second command on its own line', 'claude --verbose\necho done'],
    ["PowerShell's stop-parsing token", 'claude --% --verbose']
  ])('refuses a recorded command with %s', (_label, agentCommand) => {
    expect(claudeFork('default', '', agentCommand)).toEqual({ refused: 'unreadable-permissions' })
  })

  // The resume rewriter must not read another option's value as a selector or a terminator.
  it.each([
    [
      "--system-prompt '--resume=--permission-mode=plan' --verbose",
      "--system-prompt '--resume=--permission-mode=plan' --verbose '--resume'"
    ],
    ['--system-prompt -- --verbose', "--system-prompt -- --verbose '--resume'"]
  ])('forks intact past %s', (options, kept) => {
    expect(commandOf(claudeFork('default', '', `claude ${options}`))).toContain(`claude ${kept}`)
  })

  // The planner appends after the prompt when it cannot splice; Claude would then start unforked.
  it('refuses a command whose fork arguments would land in the prompt', () => {
    expect(claudeFork(undefined, '', 'claude --verbose -- "$(date)"')).toEqual({
      refused: 'unreadable-permissions'
    })
  })

  it("keeps another option's value that reads like a permission flag", () => {
    const command = commandOf(
      claudeFork('default', '', "claude --system-prompt '--permission-mode=plan' --verbose")
    )
    expect(command).toContain(
      "claude --system-prompt '--permission-mode=plan' --verbose '--resume'"
    )
  })

  it('checks only the line that runs: a recorded command, not an unused override', () => {
    const command = commandOf(claudeFork('default', '', 'claude --verbose', 'claude $CLAUDE_FLAGS'))
    expect(command).toContain("claude --verbose '--resume'")
  })
})
