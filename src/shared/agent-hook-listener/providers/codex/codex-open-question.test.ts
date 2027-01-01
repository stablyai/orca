import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createHookListenerState, type HookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'
import { transcriptPollUpdate } from '../../transcript-poll-policy'
import {
  createPrefetchedRolloutReads,
  withPrefetchedRolloutReads
} from './codex-rollout-prefetch-scope'
import { pollCodexTranscriptStatus, readCodexTranscriptPoll } from './codex-transcript-poll'
import { getOrCreateCodexSubagentTranscriptState, reconcileRemoteCodexState } from './codex-state'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const CHILD_ID = '019a8f4b-2c1d-7e00-9a00-000000000001'
const QUESTIONS = {
  questions: [{ id: 'a', header: 'Pick', question: 'Which?', options: [{ label: 'x' }] }]
}

let directory: string
let rollout: string
let childRollout: string
let state: HookListenerState
let body: Record<string, unknown>

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'codex-open-question-'))
  rollout = join(directory, 'rollout-2026-12-24T00-00-00-parent.jsonl')
  childRollout = join(directory, `rollout-2026-12-24T00-00-01-${CHILD_ID}.jsonl`)
  writeFileSync(rollout, '')
  state = createHookListenerState()
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'go' })
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

function post(payload: Record<string, unknown>) {
  body = {
    paneKey: PANE_KEY,
    env: 'env-1',
    payload: { session_id: 'lead', turn_id: 'turn-1', transcript_path: rollout, ...payload }
  }
  const row = normalizeHookPayload(state, 'codex', body, 'env-1')
  if (row) {
    upsertBoundedAgentHookStatus(state, row)
  }
}

function ask(callId: string, extra: Record<string, unknown> = {}) {
  post({
    hook_event_name: 'PreToolUse',
    tool_name: 'request_user_input',
    tool_use_id: callId,
    tool_input: QUESTIONS,
    ...extra
  })
}

function write(payload: Record<string, unknown>, path = rollout) {
  appendFileSync(path, `${JSON.stringify({ type: 'response_item', payload })}\n`)
}

function scriptOutput(...texts: string[]) {
  write({
    type: 'custom_tool_call_output',
    call_id: 'call_script',
    output: texts.map((text) => ({ type: 'input_text', text }))
  })
}

async function poll() {
  const original = state.lastStatusByPaneKey.get(PANE_KEY)!
  const reads = await readCodexTranscriptPoll(state, PANE_KEY)
  try {
    const row = pollCodexTranscriptStatus(state, original, body, 'env-1', reads)!
    const next = transcriptPollUpdate('codex', original, row) ?? original
    upsertBoundedAgentHookStatus(state, next)
    return next.payload
  } finally {
    reads.batch.release()
  }
}

it('stops waiting only once the rollout ends the asked call', async () => {
  // An id can be reused, so an answered earlier call proves nothing about this one.
  write({ type: 'function_call_output', call_id: 'call_0', output: '{"answers":{}}' })
  write({ type: 'function_call', call_id: 'call_0', name: 'request_user_input' })
  ask('call_0')
  write({ type: 'function_call_output', call_id: 'call_1', output: 'done' })
  expect(await poll()).toMatchObject({ state: 'waiting', mainAgent: { state: 'waiting' } })

  write({
    type: 'function_call_output',
    call_id: 'call_0',
    output: 'request_user_input is unavailable in Default mode'
  })
  const row = await poll()
  expect(row).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
  expect(row.interactivePrompt).toBeUndefined()
})

it('stops waiting for a scripted question only on its own rejection', async () => {
  const rejection = 'Script error:\nrequest_user_input is unavailable in Default mode'
  scriptOutput('Script failed\nOutput:\n', rejection)
  write({ type: 'custom_tool_call', call_id: 'call_script', name: 'exec' })
  ask('exec-2caeb346-c59d-45f7-bc9a-8cc7380b8c56')
  scriptOutput('Script running with cell ID 1\nOutput:\n')
  scriptOutput('Script completed\nOutput:\n', 'request_user_input is unavailable in Default mode')
  expect(await poll()).toMatchObject({ state: 'waiting' })

  scriptOutput('Script failed\nOutput:\n', rejection)
  expect(await poll()).toMatchObject({ state: 'working', mainAgent: { state: 'working' } })
})

it('keeps a question waiting when an unread rejection ended an earlier one', async () => {
  scriptOutput('Script error:\nrequest_user_input requires non-empty options for every question')
  // Too long for the rollout reader, so nothing but its position tells the scripts apart.
  write({ type: 'custom_tool_call', call_id: 'call_script', input: ' '.repeat(300 * 1024) })
  ask('exec-2caeb346-c59d-45f7-bc9a-8cc7380b8c56')
  expect(await poll()).toMatchObject({ state: 'waiting', mainAgent: { state: 'waiting' } })
})

it("clears a child's rejected question", async () => {
  writeFileSync(childRollout, '')
  const child = { agent_id: CHILD_ID, transcript_path: childRollout }
  ask('call_child', child)
  expect(await poll()).toMatchObject({ state: 'waiting', subagents: [{ state: 'waiting' }] })

  write({ type: 'function_call_output', call_id: 'call_child', output: 'root only' }, childRollout)
  expect(await poll()).toMatchObject({ state: 'working', subagents: [{ state: 'working' }] })
})

it('publishes an open async question uncovered by a rejected blocking question', async () => {
  const asyncQuestion = {
    tool_name: 'request_user_input_async',
    tool_use_id: 'async_0',
    tool_input: { questions: [{ title: 'SQLite or Postgres?' }] }
  }
  post({ hook_event_name: 'PreToolUse', ...asyncQuestion })
  post({ hook_event_name: 'PostToolUse', ...asyncQuestion })
  ask('call_blocking')
  expect(state.lastStatusByPaneKey.get(PANE_KEY)?.payload.toolName).toBe('request_user_input')

  write({
    type: 'function_call_output',
    call_id: 'call_blocking',
    output: 'request_user_input is unavailable in Default mode'
  })
  expect(await poll()).toMatchObject({
    state: 'waiting',
    mainAgent: { state: 'waiting' },
    toolName: 'request_user_input_async',
    toolInput: 'SQLite or Postgres?'
  })
})

it('keeps a question waiting when its hook deferred reading unread rollout bytes', async () => {
  scriptOutput('Script error:\nrequest_user_input requires non-empty options for every question')
  write({ type: 'custom_tool_call', call_id: 'call_script', input: ' '.repeat(300 * 1024) })
  withPrefetchedRolloutReads(createPrefetchedRolloutReads(), () => {
    ask('exec-2caeb346-c59d-45f7-bc9a-8cc7380b8c56')
  })
  expect(await poll()).toMatchObject({ state: 'waiting', mainAgent: { state: 'waiting' } })
})

it('does not let a prior question output clear a later approval that omits transcript_path', async () => {
  ask('call_0')
  post({
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf build' },
    transcript_path: undefined
  })
  write({ type: 'function_call_output', call_id: 'call_0', output: '{"answers":{}}' })
  expect(await poll()).toMatchObject({
    state: 'waiting',
    mainAgent: { state: 'waiting' },
    toolName: 'Bash',
    toolInput: 'rm -rf build'
  })
})

function writeTurnModel(model: string) {
  appendFileSync(rollout, `${JSON.stringify({ type: 'turn_context', payload: { model } })}\n`)
}

it('syncs turn_context model switches on hooks and polls without reverting hooks', async () => {
  post({ hook_event_name: 'SessionStart', source: 'startup', model: 'gpt-5.3-codex' })
  writeTurnModel('gpt-5.4')
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'switch', model: 'gpt-5.3-codex' })
  expect(state.lastStatusByPaneKey.get(PANE_KEY)?.payload.model).toBe('gpt-5.4')
  post({ hook_event_name: 'PreToolUse', tool_name: 'Bash', model: 'gpt-5.3-codex' })
  expect(state.lastStatusByPaneKey.get(PANE_KEY)?.payload.model).toBe('gpt-5.4')

  writeTurnModel('gpt-5.4-mini')
  expect((await poll()).model).toBe('gpt-5.4-mini')

  post({ hook_event_name: 'UserPromptSubmit', prompt: 'fresh', model: 'gpt-6.0' })
  expect(state.lastStatusByPaneKey.get(PANE_KEY)?.payload.model).toBe('gpt-6.0')
})

it('preserves turn_context model across pre-lead polls and unknown lastHookModel', async () => {
  const fresh = createHookListenerState()
  const transcript = getOrCreateCodexSubagentTranscriptState(fresh, PANE_KEY)
  transcript.parent.filePath = rollout
  writeTurnModel('gpt-5.4')
  const reads = await readCodexTranscriptPoll(fresh, PANE_KEY)
  try {
    pollCodexTranscriptStatus(fresh, state.lastStatusByPaneKey.get(PANE_KEY)!, body, 'env-1', reads)
  } finally {
    reads.batch.release()
  }
  expect(transcript.pendingTurnModel).toBe('gpt-5.4')

  const resumed = normalizeHookPayload(
    fresh,
    'codex',
    {
      paneKey: PANE_KEY,
      env: 'env-1',
      payload: {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'lead',
        turn_id: 'turn-2',
        transcript_path: rollout,
        prompt: 'resume',
        model: 'gpt-5.3-codex'
      }
    },
    'env-1'
  )
  expect(resumed?.payload.model).toBe('gpt-5.4')
})

it('applies polled root model on child-attributed remote polls without changing root state', () => {
  const remote = createHookListenerState()
  const subagents = [{ id: CHILD_ID, state: 'working' as const, startedAt: 1000 }]
  const previous = {
    state: 'working' as const,
    prompt: 'work',
    agentType: 'codex' as const,
    model: 'gpt-5.3-codex',
    mainAgent: { state: 'working' as const, stateStartedAt: 1000 },
    subagents
  }
  const polled = reconcileRemoteCodexState(
    remote,
    PANE_KEY,
    undefined,
    CHILD_ID,
    {
      state: 'working',
      prompt: '',
      agentType: 'codex',
      model: 'gpt-5.4',
      mainAgent: { state: 'done', stateStartedAt: 2000 },
      subagents
    },
    previous
  )
  expect(polled.model).toBe('gpt-5.4')
  expect(polled.mainAgent).toEqual({ state: 'working', stateStartedAt: 1000 })
})
