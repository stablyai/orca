import { expect, it } from 'vitest'
import { agentWorksBehindQuestion } from '../../../agent-status/lifecycle/agent-works-behind-question'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const TURN = { session_id: 'session-1', turn_id: 'turn-1' }

function codexPane() {
  const state = createHookListenerState()
  return (payload: Record<string, unknown>) => {
    const event = normalizeHookPayload(
      state,
      'codex',
      {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        tabId: 'tab-1',
        worktreeId: 'folder-workspace',
        env: 'production',
        version: '1',
        payload: { ...TURN, ...payload }
      },
      'production'
    )
    if (!event) {
      throw new Error('Expected a Codex status')
    }
    return { ...event.payload, hasExplicitPrompt: event.hasExplicitPrompt }
  }
}

const QUESTION = {
  tool_name: 'request_user_input_async',
  tool_use_id: 'question-1',
  tool_input: { questions: [{ title: 'SQLite or Postgres?' }] }
}

function workingBehindQuestion() {
  const report = codexPane()
  const task = report({ hook_event_name: 'UserPromptSubmit', prompt: 'Build the cache' })
  expect(task.hasExplicitPrompt).toBe(true)
  report({ hook_event_name: 'PreToolUse', ...QUESTION })
  const open = report({ hook_event_name: 'PostToolUse', ...QUESTION })
  expect(agentWorksBehindQuestion(open)).toBe(true)
  return report
}

function bash(command: string, id: string) {
  return { tool_name: 'Bash', tool_use_id: id, tool_input: { command } }
}

/** Codex sends PermissionRequest without the call's id. */
function asked({ tool_name, tool_input }: { tool_name: string; tool_input: unknown }) {
  return { tool_name, tool_input }
}

it('keeps the task prompt when an async question is answered', () => {
  const report = workingBehindQuestion()
  const answer = {
    answer: 'SQLite',
    question: 'SQLite or Postgres?',
    questionItemId: JSON.stringify(['request_user_input_async', 'question-1', 0])
  }
  const resumed = report({
    hook_event_name: 'UserPromptSubmit',
    prompt: `<send_user_message_question_reply>\n${JSON.stringify([answer])}\n</send_user_message_question_reply>`
  })
  expect(resumed).toMatchObject({
    state: 'working',
    prompt: 'Build the cache',
    hasExplicitPrompt: false
  })

  const done = report({ hook_event_name: 'Stop', last_assistant_message: 'Done.' })
  expect(done).toMatchObject({ state: 'done', prompt: 'Build the cache' })
})

it('keeps the first of two approvals when the second resolves first', () => {
  const report = workingBehindQuestion()
  const build = bash('rm -rf build', 'build')
  const publish = bash('pnpm publish', 'publish')
  for (const call of [build, publish]) {
    report({ hook_event_name: 'PreToolUse', ...call })
    report({ hook_event_name: 'PermissionRequest', ...asked(call) })
  }

  const secondDone = report({ hook_event_name: 'PostToolUse', ...publish })
  expect(secondDone).toMatchObject({ toolName: 'Bash', toolInput: 'rm -rf build' })
  expect(agentWorksBehindQuestion(secondDone)).toBe(false)

  // request_user_input takes the exclusive lock, and a refused one sends no PostToolUse.
  report({
    hook_event_name: 'PreToolUse',
    tool_name: 'request_user_input',
    tool_input: { questions: [{ id: 'mode', question: 'Plan or code?' }] }
  })
  const next = report({ hook_event_name: 'PreToolUse', ...bash('pnpm lint', 'lint') })
  expect(agentWorksBehindQuestion(next)).toBe(true)
})

it('keeps an MCP approval until its own call ends, even with rewritten arguments', () => {
  const report = workingBehindQuestion()
  const upload = (id: string) => ({
    tool_name: 'mcp__docs__upload',
    tool_use_id: id,
    tool_input: { file: `/tmp/${id}.pdf` }
  })
  report({ hook_event_name: 'PreToolUse', ...upload('secret') })
  report({ hook_event_name: 'PreToolUse', ...upload('public') })
  report({ hook_event_name: 'PermissionRequest', ...asked(upload('secret')) })

  const sibling = report({ hook_event_name: 'PostToolUse', ...upload('public') })
  expect(agentWorksBehindQuestion(sibling)).toBe(false)
  // Codex swaps file arguments for uploads after approval and before PostToolUse.
  const done = report({
    hook_event_name: 'PostToolUse',
    ...upload('secret'),
    tool_input: { file: { file_id: 'file-1' } }
  })
  expect(agentWorksBehindQuestion(done)).toBe(true)
})
