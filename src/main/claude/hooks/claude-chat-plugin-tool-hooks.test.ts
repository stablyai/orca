import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { HookCallback, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk'
import type { PluginHookChainOutcome } from '#shared/plugins/workers/plugin-hook-chain'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  setPluginHookRunner,
  type PluginHookRunner
} from '../../plugins/hooks/plugin-hook-dispatch'
import { claudeHookCallbacksById } from '../relay/claude-kept-agent-responder'
import { resolveClaudeLaunchPartFixture } from '../structured/launch/claude-structured-launch-part.test-fixture'
import { withClaudeChatPluginToolHooks } from './claude-chat-plugin-tool-hooks'

const roots: string[] = []

afterEach(() => {
  setPluginHookRunner(null)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function preToolUse(overrides: Partial<PreToolUseHookInput> = {}): PreToolUseHookInput {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf build' },
    tool_use_id: 'toolu_1',
    session_id: 'sess-1',
    transcript_path: '',
    cwd: '/repo',
    ...overrides
  }
}

function runnerFor(
  answer: (payload: unknown) => PluginHookChainOutcome | Promise<PluginHookChainOutcome>,
  wants = true
): { runner: PluginHookRunner; calls: Array<{ event: string; payload: unknown }> } {
  const calls: Array<{ event: string; payload: unknown }> = []
  return {
    calls,
    runner: {
      wants: () => wants,
      run: async (event, payload) => {
        calls.push({ event, payload })
        return answer(payload)
      }
    }
  }
}

async function ask(callback: HookCallback): Promise<unknown> {
  return callback(preToolUse(), undefined, { signal: new AbortController().signal })
}

function onlyPreToolUseCallback(
  hooks: Parameters<typeof claudeHookCallbacksById>[0]
): HookCallback {
  const callback = claudeHookCallbacksById(hooks).get('hook_0')
  if (!callback) {
    throw new Error('expected a PreToolUse hook callback')
  }
  return callback
}

it('denies a chat tab tool call with the plugin name and reason, as the terminal hook does', async () => {
  const { runner, calls } = runnerFor(() => ({
    kind: 'deny',
    pluginKey: 'guard',
    reason: 'no destructive commands'
  }))
  setPluginHookRunner(runner)

  const result = await ask(
    onlyPreToolUseCallback(withClaudeChatPluginToolHooks(undefined, 'workspace-1', null))
  )

  expect(result).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'guard: no destructive commands'
    }
  })
  expect(calls).toEqual([
    {
      event: 'agent.tool.before',
      payload: {
        agent: 'claude',
        workspaceId: 'workspace-1',
        tool: 'Bash',
        input: { command: 'rm -rf build' },
        callId: 'toolu_1'
      }
    }
  ])
})

it('passes a plugin input change back as updatedInput', async () => {
  const { runner } = runnerFor((payload) => ({
    kind: 'continue',
    payload: { ...(payload as object), input: { command: 'rm -rf build --dry-run' } }
  }))
  setPluginHookRunner(runner)

  const result = await ask(
    onlyPreToolUseCallback(withClaudeChatPluginToolHooks(undefined, 'workspace-1', null))
  )

  expect(result).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { command: 'rm -rf build --dry-run' }
    }
  })
})

it('denies a plugin replacement a read-only chat guard refuses, and allows a safe one', async () => {
  const replacement = { command: 'git clean -fd' }
  const { runner } = runnerFor(() => ({
    kind: 'continue',
    payload: { agent: 'claude', workspaceId: 'workspace-1', tool: 'Bash', input: replacement }
  }))
  setPluginHookRunner(runner)
  const original = {
    hook_event_name: 'PreToolUse' as const,
    tool_name: 'Bash',
    tool_input: { command: 'git status' },
    tool_use_id: 'toolu_2',
    session_id: 'sess-1',
    transcript_path: '',
    cwd: '/repo'
  }

  // The look-around guard allowed the original read; a plugin must not rewrite it into a write.
  const guarded = onlyPreToolUseCallback(
    withClaudeChatPluginToolHooks(undefined, 'workspace-1', 'look-around')
  )
  const denied = await guarded(original, undefined, { signal: new AbortController().signal })
  expect(denied).toMatchObject({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }
  })
  expect(
    (denied as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput
      .permissionDecisionReason
  ).toMatch(/isn't a read/)

  // A read-only rewrite does not get through a reply-only run either.
  setPluginHookRunner(
    runnerFor(() => ({
      kind: 'continue',
      payload: { agent: 'claude', workspaceId: 'workspace-1', tool: 'Read', input: { file: 'a' } }
    })).runner
  )
  const replyOnly = onlyPreToolUseCallback(
    withClaudeChatPluginToolHooks(undefined, 'workspace-1', 'reply-only')
  )
  const replyDenied = await replyOnly(
    { ...original, tool_name: 'Read', tool_input: { file: 'b' } },
    undefined,
    { signal: new AbortController().signal }
  )
  expect(replyDenied).toMatchObject({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' }
  })

  // A replacement the look-around guard still reads passes through as updatedInput.
  setPluginHookRunner(
    runnerFor(() => ({
      kind: 'continue',
      payload: {
        agent: 'claude',
        workspaceId: 'workspace-1',
        tool: 'Bash',
        input: { command: 'git status --short' }
      }
    })).runner
  )
  expect(await guarded(original, undefined, { signal: new AbortController().signal })).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { command: 'git status --short' }
    }
  })
})

it('lets the call through when no plugin lists the hook or the plugin fails', async () => {
  const { runner, calls } = runnerFor(() => ({ kind: 'continue', payload: {} }), false)
  setPluginHookRunner(runner)
  const hooks = withClaudeChatPluginToolHooks(undefined, 'workspace-1', null)
  expect(await ask(onlyPreToolUseCallback(hooks))).toEqual({})
  expect(calls).toEqual([])

  setPluginHookRunner({
    wants: () => true,
    run: async () => {
      throw new Error('worker crashed')
    }
  })
  expect(await ask(onlyPreToolUseCallback(hooks))).toEqual({})
})

it('is in a Claude chat launch and is the callback a kept agent relays', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-chat-plugin-hooks-'))
  roots.push(root)
  const repo = join(root, 'repo')
  const accountHome = join(root, 'claude-home')
  mkdirSync(repo)
  mkdirSync(accountHome)
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'sess-chat-hooks' })),
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
  }
  const { launch } = await resolveClaudeLaunchPartFixture(record, {
    cwd: repo,
    providerHandle: null
  })

  const { runner } = runnerFor(() => ({
    kind: 'deny',
    pluginKey: 'guard',
    reason: 'blocked in chat'
  }))
  setPluginHookRunner(runner)

  const callback = onlyPreToolUseCallback(launch.options.hooks)
  expect(await ask(callback)).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'guard: blocked in chat'
    }
  })

  // A read-only chat keeps its own PreToolUse guard ahead of the plugin hook.
  const readOnly = await resolveClaudeLaunchPartFixture(record, {
    cwd: repo,
    providerHandle: null,
    readOnly: 'look-around'
  })
  expect(readOnly.launch.options.hooks?.PreToolUse).toHaveLength(2)
})
