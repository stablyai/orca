import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createHookListenerState, type HookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'
import { pollCodexTranscriptStatus, readCodexTranscriptPoll } from './codex-transcript-poll'

const CHILD_ID = '019a8f4b-2c1d-7e00-9a00-000000000001'
const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const directories: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function jsonl(records: object[]): string {
  return records.map((value) => `${JSON.stringify(value)}\n`).join('')
}

function parentActivity(
  kind: 'started' | 'interacted' | 'interrupted',
  occurredAtMs?: number
): object {
  return {
    type: 'event_msg',
    payload: {
      type: 'sub_agent_activity',
      kind,
      agent_thread_id: CHILD_ID,
      agent_path: '/root/researcher',
      ...(occurredAtMs === undefined ? {} : { occurred_at_ms: occurredAtMs })
    }
  }
}

function setupPane(startMs: number): {
  state: HookListenerState
  parentPath: string
  childPath: string
  post: (payload: Record<string, unknown>) => ReturnType<typeof normalizeHookPayload>
  poll: () => Promise<ReturnType<typeof pollCodexTranscriptStatus>>
} {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(startMs)
  const directory = mkdtempSync(join(tmpdir(), 'codex-child-perm-order-'))
  directories.push(directory)
  const parentPath = join(directory, 'rollout-2026-11-25T00-00-00-parent.jsonl')
  const childPath = join(directory, `rollout-2026-11-25T00-00-01-${CHILD_ID}.jsonl`)
  writeFileSync(parentPath, '')
  writeFileSync(
    childPath,
    jsonl([{ type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-child' } }])
  )
  const state = createHookListenerState()
  const lead = { session_id: 'lead', turn_id: 'turn-lead', transcript_path: parentPath }
  let lastBody: Record<string, unknown> = {}
  const post = (payload: Record<string, unknown>) => {
    const body = {
      paneKey: PANE_KEY,
      env: 'env-1',
      payload: JSON.stringify(payload.agent_id ? payload : { ...lead, ...payload })
    }
    lastBody = body
    const row = normalizeHookPayload(state, 'codex', body, 'env-1')
    if (row) {
      upsertBoundedAgentHookStatus(state, row)
    }
    return row
  }
  const poll = async () => {
    const original = state.lastStatusByPaneKey.get(PANE_KEY)
    if (!original) {
      throw new Error('Expected existing status row before polling')
    }
    const reads = await readCodexTranscriptPoll(state, PANE_KEY)
    try {
      const next = pollCodexTranscriptStatus(state, original, lastBody, 'env-1', reads)
      if (next) {
        upsertBoundedAgentHookStatus(state, next)
      }
      return next
    } finally {
      reads.batch.release()
    }
  }
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'Investigate failure' })
  return { state, parentPath, childPath, post, poll }
}

it('keeps child PermissionRequest waiting when poll applies older, tied, or untimestamped parent activity', async () => {
  const { parentPath, post, poll } = setupPane(1_700_000_000_000)

  // Parent writes started/interacted before the child asks for approval, but the poll reads them after.
  appendFileSync(
    parentPath,
    jsonl([
      parentActivity('started', 1_700_000_001_000),
      parentActivity('interacted', 1_700_000_001_500),
      {
        type: 'event_msg',
        timestamp: new Date(1_700_000_001_800).toISOString(),
        payload: {
          type: 'sub_agent_activity',
          kind: 'interacted',
          agent_thread_id: CHILD_ID
        }
      },
      parentActivity('interacted')
    ])
  )

  vi.setSystemTime(1_700_000_002_000)
  const permRow = post({
    hook_event_name: 'PermissionRequest',
    agent_id: CHILD_ID,
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf tmp' }
  })
  expect(permRow?.payload.state).toBe('waiting')
  expect(permRow?.payload.subagents).toMatchObject([{ id: CHILD_ID, state: 'waiting' }])

  // Same-millisecond tie must also preserve waiting.
  appendFileSync(parentPath, jsonl([parentActivity('interacted', 1_700_000_002_000)]))

  vi.setSystemTime(1_700_000_002_500)
  const polled = await poll()
  expect(polled?.payload.state).toBe('waiting')
  expect(polled?.payload.subagents).toMatchObject([
    { id: CHILD_ID, description: 'researcher', state: 'waiting' }
  ])
})

it('updates waiting child to working on genuinely newer parent activity', async () => {
  const { parentPath, post, poll } = setupPane(1_700_000_000_000)

  vi.setSystemTime(1_700_000_002_000)
  post({
    hook_event_name: 'PermissionRequest',
    agent_id: CHILD_ID,
    tool_name: 'Bash'
  })

  appendFileSync(parentPath, jsonl([parentActivity('interacted', 1_700_000_003_000)]))
  vi.setSystemTime(1_700_000_003_500)
  const polled = await poll()
  expect(polled?.payload.state).toBe('working')
  expect(polled?.payload.subagents).toMatchObject([
    { id: CHILD_ID, description: 'researcher', state: 'working' }
  ])
})

it('preserves post-approval hooks, repeated PermissionRequests, and interrupt retirement', async () => {
  const { parentPath, post, poll } = setupPane(1_700_000_000_000)

  vi.setSystemTime(1_700_000_002_000)
  post({ hook_event_name: 'PermissionRequest', agent_id: CHILD_ID, tool_name: 'Bash' })

  // Approval resolves via child PostToolUse.
  vi.setSystemTime(1_700_000_002_500)
  const resumed = post({ hook_event_name: 'PostToolUse', agent_id: CHILD_ID, tool_name: 'Bash' })
  expect(resumed?.payload.state).toBe('working')
  expect(resumed?.payload.subagents).toMatchObject([{ id: CHILD_ID, state: 'working' }])

  // A second PermissionRequest is protected against an older parent interacted record.
  appendFileSync(parentPath, jsonl([parentActivity('interacted', 1_700_000_003_500)]))
  vi.setSystemTime(1_700_000_004_000)
  post({ hook_event_name: 'PermissionRequest', agent_id: CHILD_ID, tool_name: 'Bash' })

  vi.setSystemTime(1_700_000_004_500)
  const stillWaiting = await poll()
  expect(stillWaiting?.payload.state).toBe('waiting')
  expect(stillWaiting?.payload.subagents).toMatchObject([{ id: CHILD_ID, state: 'waiting' }])

  // Parent interrupt still retires a waiting child.
  appendFileSync(parentPath, jsonl([parentActivity('interrupted', 1_700_000_005_000)]))
  vi.setSystemTime(1_700_000_005_500)
  const retired = await poll()
  expect(retired?.payload.state).toBe('working')
  expect(retired?.payload.subagents).toBeUndefined()
})
