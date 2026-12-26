import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAgentChildWorkAdmission } from '#shared/agent-status/child-work/agent-status-child-work-admission'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { reconcileAgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { createAgentStatusStore } from '#shared/agent-status/store/agent-status-store'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { OMP_ACP_DIALECT } from './omp-dialect'

const frameSchema = z.looseObject({
  direction: z.enum(['in', 'out']),
  message: z.looseObject({
    id: z.number().optional(),
    method: z.string().optional(),
    params: z.unknown().optional(),
    result: z.unknown().optional()
  })
})

const promptResultSchema = z.looseObject({ stopReason: z.enum(['end_turn', 'cancelled']) })

type Frame = z.infer<typeof frameSchema>

// Recorded from `omp acp` 19.1.1: one task call running several subagents.
function recording(fixture: string): Frame[] {
  return readFileSync(join(import.meta.dirname, '../fixtures', fixture), 'utf8')
    .trim()
    .split('\n')
    .map((line) => frameSchema.parse(JSON.parse(line)))
}

const promptSent = (id: number): Frame => ({
  direction: 'out',
  message: { id, method: 'session/prompt' }
})
const promptEnded = (id: number, stopReason: string): Frame => ({
  direction: 'in',
  message: { id, result: { stopReason } }
})

/** The host's records, and whether any evidence reached it only after a turn ended. */
function replay(frames: Frame[]): { records: string[]; toldAfterTurn: boolean } {
  const evidence: AgentChildWorkEvidence[] = []
  let toldAfterTurn = false
  const lane = new AcpStructuredLane({
    sink: {
      tryAppendTransition: (transition) => {
        transition.onPublished?.()
        return { accepted: true }
      }
    },
    sessionId: 'chat-1',
    agent: 'omp',
    agentName: 'OMP',
    generation: 'gen-1',
    providerSessionId: 'session-1',
    dialect: OMP_ACP_DIALECT,
    logger: { warn: () => {}, error: () => {} },
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    },
    onChildWorkEvidence: (edges) => {
      evidence.push(...edges)
      toldAfterTurn ||= lane.openTurnId === null
    }
  })
  const { translator } = lane
  frames.forEach(({ direction, message }, at) => {
    if (direction === 'out' && message.method === 'session/prompt') {
      lane.apply(translator.openPrompt(`send-${message.id}`, at).events)
    } else if (direction === 'in' && message.method === 'session/update') {
      lane.apply(translator.notification('session/update', message.params, at))
    } else if (direction === 'in' && message.result !== undefined) {
      const { stopReason } = promptResultSchema.parse(message.result)
      lane.apply(translator.promptResult(`send-${message.id}`, { stopReason }, at))
    }
  })
  const replayed = { records: hostRecords(evidence), toldAfterTurn }
  lane.dispose()
  return replayed
}

/** Each subagent as the host keeps it: outcome, tokens and reply. */
function hostRecords(evidence: AgentChildWorkEvidence[]): string[] {
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/w', workspaceKind: 'folder' },
    '11111111-1111-4111-8111-111111111111'
  )
  const store = createAgentStatusStore({ epoch: 'omp-subagents', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  let minted = 0
  const admission = createAgentChildWorkAdmission(store, {
    mintChildWorkId: () => `child-${++minted}`
  })
  reconcileAgentChildWorkEvidence({ store, admission, parent, provider: 'omp', evidence })
  return store
    .getChildren(parent)
    .map(
      ({ description, outcome, totalTokens, lastMessage }) =>
        `${description}: ${outcome} ${totalTokens} ${lastMessage}`
    )
}

describe('OMP task subagents', () => {
  it('ends each subagent of a blocking task call with its reply and tokens', () => {
    expect(replay(recording('omp-v19-task-subagents.jsonl')).records).toEqual([
      'Count files in the current directory: succeeded 13008 1',
      'Ping: succeeded 11244 PONG',
      'Refuse: succeeded 11393 Status: aborted Error: refused on purpose'
    ])
  })

  it('ends background subagents from task progress and takes their reply from wait', () => {
    expect(replay(recording('omp-v19-task-subagents-async.jsonl')).records).toEqual([
      'Ping: succeeded 6745 PONG',
      'Count: succeeded 7636 1'
    ])
  })

  it('ends background subagents as unknown before the turn end, until a later wait reports them', () => {
    const frames = recording('omp-v19-task-subagents-async.jsonl')
    const cut = [...frames.slice(0, 11), promptEnded(3, 'end_turn')]
    expect(replay(cut)).toEqual({
      records: ['Ping: unknown undefined undefined', 'Count: unknown undefined undefined'],
      toldAfterTurn: false
    })
    expect(replay([...cut, promptSent(4), frames[28], frames[66]]).records).toEqual([
      'Ping: succeeded undefined PONG',
      'Count: succeeded undefined 1'
    ])
  })

  it('ends the subagents of a cancelled blocking task call as unknown before the turn end', () => {
    const running = recording('omp-v19-task-subagents.jsonl').slice(0, 11)
    const update = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'toolu_01JqvCiAPqadMq2nNpDNQdpF',
      status: 'failed'
    }
    const failed: Frame = {
      direction: 'in',
      message: { method: 'session/update', params: { sessionId: 'session-1', update } }
    }
    expect(replay([...running, failed, promptEnded(3, 'cancelled')])).toEqual({
      records: [
        'Count: unknown undefined undefined',
        'Ping: unknown 11244 undefined',
        'Refuse: unknown undefined undefined'
      ],
      toldAfterTurn: false
    })
  })
})
