import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-hook-outcome'
import type {
  AgentJournalItemBody,
  AgentJournalRowAttribution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { createClaudeJournalTranslator } from '../../../claude/structured/journal/claude-structured-journal-translation'
import { createCodexJournalTranslator } from '../../../codex/structured/journal/codex-structured-journal-translation'

type RecordedRow = { body: AgentJournalItemBody; options?: AgentJournalRowAttribution }

function createRecordingSink() {
  const rows: RecordedRow[] = []
  return {
    rows,
    sink: {
      appendItem: (
        _id: unknown,
        body: AgentJournalItemBody,
        options?: AgentJournalRowAttribution
      ) => rows.push({ body, options }),
      appendTombstone: () => {},
      publish: () => {}
    }
  }
}

const statusRows = (rows: readonly RecordedRow[]) =>
  rows.flatMap((row) =>
    row.body.kind === 'status' ? [{ body: row.body, options: row.options }] : []
  )

describe('failed hook frame suppression across real adapters', () => {
  it('suppresses Codex exit-127 hook/completed failures while preserving answers, refusals, warnings and turn errors', () => {
    const recording = createRecordingSink()
    const translator = createCodexJournalTranslator({
      sessionId: 's1',
      primaryThreadId: () => 't1',
      sink: recording.sink
    })
    const send = (method: string, params: Record<string, unknown>) =>
      translator.handle({ type: 'notification', sessionId: 's1', threadId: 't1', method, params })

    const warningParams = { threadId: 't1', turnId: 'turn-1', message: 'Deprecated config key' }
    const turnErrorParams = {
      threadId: 't1',
      turnId: 'turn-3',
      willRetry: false,
      error: {
        message: 'Model unavailable',
        codexErrorInfo: 'modelNotFound',
        additionalDetails: null
      }
    }

    send('turn/started', { threadId: 't1', turn: { id: 'turn-1' } })
    send('item/completed', {
      threadId: 't1',
      turnId: 'turn-1',
      item: { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Hello' }] }
    })
    send('item/started', {
      threadId: 't1',
      turnId: 'turn-1',
      item: { type: 'agentMessage', id: 'a1', text: '' }
    })
    send('item/completed', {
      threadId: 't1',
      turnId: 'turn-1',
      item: { type: 'agentMessage', id: 'a1', text: 'Hello!' }
    })
    for (const index of [0, 1]) {
      send('hook/completed', {
        threadId: 't1',
        turnId: 'turn-1',
        run: {
          id: `stop:${index}:/tmp/hooks.json`,
          eventName: 'stop',
          status: 'failed',
          entries: [{ kind: 'error', text: `/bin/sh: 1: /missing/hook-${index}.sh: not found` }]
        }
      })
    }
    send('warning', warningParams)
    send('turn/completed', { threadId: 't1', turn: { id: 'turn-1', status: 'completed' } })

    send('turn/started', { threadId: 't1', turn: { id: 'turn-2' } })
    send('hook/completed', {
      threadId: 't1',
      turnId: 'turn-2',
      run: {
        id: 'user-prompt-submit:1:/tmp/hooks.json',
        eventName: 'userPromptSubmit',
        status: 'blocked',
        entries: [{ kind: 'feedback', text: 'Deploys are frozen' }]
      }
    })
    send('turn/completed', { threadId: 't1', turn: { id: 'turn-2', status: 'completed' } })

    send('turn/started', { threadId: 't1', turn: { id: 'turn-3' } })
    send('error', turnErrorParams)
    send('turn/completed', {
      threadId: 't1',
      turn: { id: 'turn-3', status: 'failed', error: turnErrorParams.error }
    })
    translator.flush()
    translator.dispose()

    expect(recording.rows.filter((r) => r.body.kind === 'message')).toEqual([
      expect.objectContaining({
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Hello!' }] }
      })
    ])

    const statuses = statusRows(recording.rows)
    expect(
      statuses.filter((r) => r.body.providerFrame?.kind === 'notification:hook/completed')
    ).toEqual([])
    expect(statuses).toContainEqual({
      body: {
        kind: 'status',
        tone: 'warning',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
        text: 'Blocked by hook: Deploys are frozen'
      },
      options: expect.objectContaining({ turnScope: { kind: 'thread' } })
    })

    const warningRow = statuses.find((r) => r.body.providerFrame?.kind === 'notification:warning')
    expect(warningRow?.body).toEqual(
      expect.objectContaining({ kind: 'status', tone: 'warning', text: 'Deprecated config key' })
    )
    expect(JSON.parse(warningRow?.body.providerFrame?.payload.head ?? 'null')).toEqual(
      warningParams
    )

    const errorRow = statuses.find((r) => r.body.providerFrame?.kind === 'notification:error')
    expect(errorRow?.body).toEqual(
      expect.objectContaining({
        kind: 'status',
        tone: 'error',
        failure: expect.objectContaining({ kind: 'modelUnavailable' })
      })
    )
    expect(JSON.parse(errorRow?.body.providerFrame?.payload.head ?? 'null')).toEqual(
      turnErrorParams
    )
  })

  it('suppresses Claude hook_response errors while preserving answers, send-backs, blocked prompts, warnings and failed turns', () => {
    const recording = createRecordingSink()
    const translator = createClaudeJournalTranslator({ sink: recording.sink })
    let clock = 1_800_000_000_000
    const send = (message: Record<string, unknown>, startsTurn?: true) => {
      clock += 100
      translator.handle({
        type: 'message',
        sessionId: 'chat-1',
        observedAt: clock,
        message: {
          session_id: '00000000-0000-4000-8000-00000000c1a0',
          parent_tool_use_id: null,
          ...message
        },
        ...(startsTurn ? { startsTurn } : {})
      })
    }

    send(
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'Say hello' }] }
      },
      true
    )
    send({
      type: 'assistant',
      uuid: 'a1',
      message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Draft hello' }] }
    })
    send({
      type: 'user',
      uuid: 'u-stop',
      isMeta: true,
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Stop hook feedback:\n[stop-check]: Finish the check.' }]
      }
    })
    send({
      type: 'assistant',
      uuid: 'a2',
      message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Hello!' }] }
    })
    send({
      type: 'system',
      subtype: 'hook_response',
      uuid: 'h1',
      hook_name: 'Stop:orca',
      hook_event: 'Stop',
      exit_code: 127,
      outcome: 'error',
      stderr: '/bin/sh: 1: missing-hook: not found'
    })
    send({
      type: 'system',
      subtype: 'informational',
      uuid: 'w1',
      level: 'warning',
      content: 'Hook warning text'
    })
    send({ type: 'result', subtype: 'success', uuid: 'r1', is_error: false, result: 'Hello!' })

    send({
      type: 'system',
      subtype: 'informational',
      uuid: 'b1',
      level: 'warning',
      prevent_continuation: true,
      content: 'UserPromptSubmit operation blocked by hook: Deploys are frozen',
      prompt_submit_outcome: { kind: 'blocked_by_hook', reason: 'Deploys are frozen' }
    })
    send(
      {
        type: 'user',
        uuid: 'u2',
        message: { role: 'user', content: [{ type: 'text', text: 'Run task' }] }
      },
      true
    )
    const failedResult = {
      type: 'result',
      subtype: 'error_during_execution',
      uuid: 'r2',
      is_error: true,
      errors: ['Execution failed']
    }
    send(failedResult)
    translator.flush()
    translator.dispose()

    expect(
      recording.rows
        .filter((r) => r.body.kind === 'message' && r.body.role === 'assistant')
        .map((r) => (r.body.kind === 'message' ? r.body.blocks : []))
    ).toEqual([[{ type: 'text', text: 'Draft hello' }], [{ type: 'text', text: 'Hello!' }]])

    const statuses = statusRows(recording.rows)
    expect(
      statuses.filter((r) => r.body.providerFrame?.kind === 'message:system:hook_response')
    ).toEqual([])
    expect(statuses).toContainEqual(
      expect.objectContaining({
        body: {
          kind: 'status',
          tone: 'warning',
          presentation: AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION,
          text: 'Stop hook feedback: Finish the check.'
        }
      })
    )
    expect(statuses).toContainEqual(
      expect.objectContaining({
        body: { kind: 'status', tone: 'warning', text: 'Hook warning text' }
      })
    )
    expect(statuses).toContainEqual(
      expect.objectContaining({
        body: {
          kind: 'status',
          tone: 'warning',
          presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
          text: 'Blocked by hook: Deploys are frozen'
        }
      })
    )
    const failedTurnRow = statuses.find(
      (r) => r.body.providerFrame?.kind === 'message:result:error_during_execution'
    )
    expect(failedTurnRow?.body).toEqual(
      expect.objectContaining({ kind: 'status', tone: 'error', text: 'Execution failed' })
    )
    expect(JSON.parse(failedTurnRow?.body.providerFrame?.payload.head ?? 'null')).toEqual(
      expect.objectContaining(failedResult)
    )
  })
})
