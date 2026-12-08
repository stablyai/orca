import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workerReadOnlyToolDecision, workerReadOnlyCommandRefusal } from './bot-look-around-policy'
import { claudeReadOnlyOptions } from '../claude/claude-structured-read-only-options'
import { disposeCodexServerRequest } from '../codex/structured/prompts/codex-server-request-disposition'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CODEX_FILE_CHANGE_APPROVAL_METHOD,
  CodexPromptRegistry
} from '../codex/structured/prompts/codex-prompt-registry'
import { acpRunRequests, acpToolFreeRun } from '../acp/session/acp-tool-free-run'
import { buildPiRpcLaunch, piToolLimit } from '../pi/rpc/launch/rpc-launch'
import { AgentCliInstallationError } from '../native-chat/agent-launch/agent-cli-installation-error'
import { admitCodexTurnPermission } from '../codex/structured/turns/codex-structured-turn-permission'
import { structuredAgentSessionImmediatePermission } from '../native-chat/agent-session-wire/options/structured-agent-session-launch-permission'

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value })

describe('worker-readonly session policy', () => {
  beforeEach(() => onPlatform('linux'))
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it.each([
    'orca orchestration send --from orca_session_id:abc --type worker_done --subject "Audit complete" --body "Checked auth module. Found 0 issues. Nothing left." --task-id task_1 --dispatch-id ctx_1 --outcome succeeded',
    "orca-dev orchestration send --from orca_session_id:abc --type worker_done --subject 'Done' --body 'Summary here' --task-id task_1 --dispatch-id ctx_1 --outcome succeeded",
    'orca-ide orchestration ask --from orca_session_id:abc --question "Which branch should I inspect?"',
    '"${ORCA_CLI_COMMAND:-orca}" orchestration task-update --from orca_session_id:abc --note "Scanning files"',
    'orca orchestration check --terminal term_1',
    'orca orchestration reply --from orca_session_id:abc --id msg_1 --body "Confirmed"',
    'git status',
    'git status --short',
    'git diff HEAD~1',
    'git log -n 5 --oneline',
    'git show HEAD:package.json',
    'git rev-parse HEAD',
    'git ls-files src/',
    'git ls-files -o',
    'git ls-files -o --exclude-standard',
    'git branch',
    'git branch -a',
    'git branch -l',
    'git branch -l main',
    'git branch --list',
    'git branch --list main',
    'git branch --show-current',
    "orca orchestration send --from orca_session_id:abc --type worker_done --subject 'Audit' --body 'Line 1 with `code`, $VAR, ! and C:\\path\nLine 2 done.' --task-id task_1 --dispatch-id ctx_1 --outcome succeeded",
    'rg "worker-readonly" src/',
    'cat package.json',
    'head -n 20 src/main/bots/bot-look-around-policy.ts',
    "orca orchestration send --from orca_session_id:abc --type worker_done --subject 'Done' --body 'It doesn'\\''t write.\nNothing left for '\\''worker-readonly'\\''.' --task-id task_1 --dispatch-id ctx_1 --outcome succeeded",
    "git status && orca orchestration send --from x --type worker_done --body 'It'\\''s clean.' && git log -1",
    'git status && git diff --stat',
    '/bin/zsh -lc \'git status && orca orchestration task-update --from orca_session_id:abc --note "ok"\''
  ])('allows read-only and orchestration reporting command: %s', (command) => {
    expect(workerReadOnlyToolDecision('Bash', { command })).toEqual({ decision: 'allow' })
  })

  it.each([
    'rm -rf src',
    'touch stray.txt',
    'mkdir tmp-dir',
    'git commit -m "sneaky"',
    'git add .',
    'git checkout -b evil',
    'git reset --hard HEAD~1',
    'git push origin main',
    'git branch -D main',
    'git branch -l -f main',
    'git branch new-branch',
    'git log --output=/tmp/out',
    'git diff -o foo',
    'git log -po out.txt',
    'git -c core.editor=sh status',
    'pnpm test',
    'npm run build',
    'vitest run',
    'oxlint src/',
    "node -e \"require('fs').writeFileSync('a','b')\"",
    'sed -i "s/a/b/" file.ts',
    'git status > out.txt',
    'git status | tee out.txt',
    'orca orchestration send --from x --type worker_done --body "$(rm -rf /)"',
    'orca orchestration send --from x --type worker_done --body "`id`"',
    'orca orchestration send --from x --type worker_done --body "$SECRET"',
    'orca orchestration send --from x --type worker_done; rm -rf /',
    "orca orchestration send --from x --type worker_done --body 'doesn'; rm -rf /; 't'",
    "orca orchestration send --from x --type worker_done --body '\\''$(id)'\\''",
    "orca orchestration send --from x --type worker_done --body 'a'\\'$(id)\\''b'",
    "orca orchestration send --from x --type worker_done --body 'a'\\''b' | tee out.txt",
    "orca orchestration send --from x --type worker_done --body 'a'\\''b' > out.txt",
    "grep 'doesn'\\''t' src/",
    'orca orchestration worker-start --spec "spawn" --worktree current --agent claude',
    'orca worktree create --name evil',
    'orca orchestration send --from x --type worker_done --pairing-code orca://pair?token=secret',
    'orca orchestration send --from x --type worker_done --environment other',
    'rg --pre=sh pattern src/',
    'rg --hostname-bin=/tmp/mutate.sh --hyperlink-format=default pattern src/'
  ])('denies mutating, test/linter, or escaping command: %s', (command) => {
    expect(workerReadOnlyToolDecision('Bash', { command }).decision).toBe('deny')
  })

  it('allows read-only Claude tools and denies write/network/subagent tools', () => {
    for (const tool of ['Read', 'Grep', 'Glob', 'LS', 'TodoWrite', 'ToolSearch']) {
      expect(workerReadOnlyToolDecision(tool, {})).toEqual({ decision: 'allow' })
    }
    for (const tool of [
      'Write',
      'Edit',
      'MultiEdit',
      'NotebookEdit',
      'WebFetch',
      'Agent',
      'Task'
    ]) {
      expect(workerReadOnlyToolDecision(tool, {}).decision).toBe('deny')
    }
    const claudeOpts = claudeReadOnlyOptions('worker-readonly')
    expect(claudeOpts.disallowedTools).toContain('Write')
    expect(claudeOpts.disallowedTools).toContain('Edit')
    expect(claudeOpts.tools).toBeUndefined()
  })

  it('applies worker-readonly rules in Codex, ACP, and Pi adapters', () => {
    const registry = new CodexPromptRegistry()
    const respond = vi.fn()
    const connection = { respond, respondWithError: vi.fn() }
    disposeCodexServerRequest(
      registry,
      connection,
      {
        id: 1,
        method: CODEX_COMMAND_APPROVAL_METHOD,
        params: {
          threadId: 't1',
          turnId: 'u1',
          itemId: 'i1',
          command:
            '/bin/zsh -lc \'orca orchestration send --from orca_session_id:1 --type worker_done --subject "ok" --body "done" --task-id t1 --dispatch-id d1 --outcome succeeded\''
        }
      },
      'worker-readonly'
    )
    expect(respond).toHaveBeenLastCalledWith(1, { decision: 'accept' })

    disposeCodexServerRequest(
      registry,
      connection,
      {
        id: 2,
        method: CODEX_COMMAND_APPROVAL_METHOD,
        params: { threadId: 't1', turnId: 'u1', itemId: 'i2', command: "/bin/zsh -lc 'pnpm test'" }
      },
      'worker-readonly'
    )
    expect(respond).toHaveBeenLastCalledWith(2, { decision: 'decline' })

    disposeCodexServerRequest(
      registry,
      connection,
      {
        id: 3,
        method: CODEX_FILE_CHANGE_APPROVAL_METHOD,
        params: { threadId: 't1', turnId: 'u1', itemId: 'i3' }
      },
      'worker-readonly'
    )
    expect(respond).toHaveBeenLastCalledWith(3, { decision: 'decline' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-readonly ACP routing reads only readOnly, never spec.
    const emptySpec = {} as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-readonly ACP routing ignores prompts.
    const emptyPrompts = {} as never
    const acp = acpRunRequests(
      { spec: emptySpec, readOnly: 'worker-readonly' },
      () => null,
      emptyPrompts
    )
    const options = [
      { optionId: 'allow', kind: 'allow_once' as const, name: 'Allow' },
      { optionId: 'deny', kind: 'reject_once' as const, name: 'Deny' }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-readonly ACP permission handler ignores context.
    const emptyCtx = {} as never
    expect(
      acp.onPermission(
        {
          sessionId: 's1',
          toolCall: { toolCallId: 'c1', kind: 'edit', rawInput: { path: 'a.ts' } },
          options
        },
        emptyCtx
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    expect(
      acp.onPermission(
        {
          sessionId: 's1',
          toolCall: {
            toolCallId: 'c2',
            kind: 'execute',
            rawInput: { command: 'git status' }
          },
          options
        },
        emptyCtx
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(
      acp.onPermission(
        {
          sessionId: 's1',
          toolCall: {
            toolCallId: 'c3',
            kind: 'execute',
            rawInput: { command: 'rm -rf a.ts' }
          },
          options
        },
        emptyCtx
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })

    // A Pi that can't turn MCP off is refused, never launched with every tool.
    expect(() => piToolLimit('worker-readonly', { status: 'ready', version: '1.0.3' })).toThrow(
      AgentCliInstallationError
    )
    const tools = piToolLimit('worker-readonly', { status: 'ready', version: '1.0.4' })
    const { args } = buildPiRpcLaunch({
      cwd: '/repo',
      command: 'pi',
      fullAccess: true,
      tools: tools!
    })
    expect(args.join(' ')).toContain('--tools read,grep,find,ls,bash --no-mcp')
  })

  it('refuses cmd.exe metacharacters inside quoted worker-readonly arguments on Windows', () => {
    onPlatform('win32')
    expect(
      workerReadOnlyCommandRefusal(
        'orca orchestration send --subject "a&calc" --body "ok"',
        'powershell'
      )
    ).toContain('cmd.exe')
    expect(
      workerReadOnlyCommandRefusal(
        'orca orchestration send --subject "Clean report" --body "Done"',
        'powershell'
      )
    ).toBeNull()
  })

  it('explains --readonly quoting rules instead of look-around copy when double quotes contain metacharacters', () => {
    const refusal = workerReadOnlyCommandRefusal(
      'orca orchestration send --from x --type worker_done --body "found `foo`"'
    )
    expect(refusal).toContain('--readonly')
    expect(refusal).toContain('single quotes')
    expect(refusal).not.toContain('Looking around')
  })

  it('forces ask/untrusted turn permissions for Codex and ACP worker-readonly sessions even under full-access', async () => {
    const immediateMode = structuredAgentSessionImmediatePermission(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only checks definition presence.
        agents: { definition: () => ({}) } as never,
        toolFreeSession: () => false,
        readOnlySession: (id) => id === 'sess-ro'
      },
      { sessionId: 'sess-ro', provider: 'codex', permissionMode: 'full-access' }
    )
    expect(immediateMode).toBe('ask')

    let turnPermission: unknown
    await admitCodexTurnPermission(
      {
        connection: { request: async () => ({}) },
        permissions: { acquiredMode: 'full-access', launchSandboxIntact: true, cwd: '/tmp' },
        readOnly: 'worker-readonly'
      },
      async (enqueue) => enqueue('full-access', false),
      (permission) => {
        turnPermission = permission
        return { kind: 'sent', response: Promise.resolve({}) }
      }
    )
    expect(turnPermission).toEqual({
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly' }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpToolFreeRun reads only readOnly and cwd.
    const acpSpec = {} as never
    const acp = acpToolFreeRun(
      { spec: acpSpec, cwd: '/tmp/repo', readOnly: 'worker-readonly' },
      { permissionMode: 'full-access' }
    )
    expect(acp.acquire.permissionMode).toBe('ask')
  })
})
