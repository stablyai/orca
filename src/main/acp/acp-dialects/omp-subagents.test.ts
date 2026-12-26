import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAgentChildWorkAdmission } from '#shared/agent-status/child-work/agent-status-child-work-admission'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { reconcileAgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { createAgentStatusStore } from '#shared/agent-status/store/agent-status-store'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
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

// Recorded from `omp acp` 19.1.1: one task call running several subagents.
function replay(fixture: string): string[] {
  const frames = readFileSync(join(import.meta.dirname, '../fixtures', fixture), 'utf8')
    .trim()
    .split('\n')
    .map((line) => frameSchema.parse(JSON.parse(line)))
  const lane = new AcpTimelineTranslator({ sessionId: 'session-1', dialect: OMP_ACP_DIALECT })
  const evidence: AgentChildWorkEvidence[] = []
  frames.forEach(({ direction, message }, at) => {
    if (direction === 'out' && message.method === 'session/prompt') {
      lane.openPrompt(`send-${message.id}`, at)
    } else if (direction === 'in' && message.method === 'session/update') {
      lane.notification('session/update', message.params, at)
    } else if (direction === 'in' && message.result !== undefined) {
      // Both recordings' prompts end normally.
      lane.promptResult(`send-${message.id}`, { stopReason: 'end_turn' }, at)
    }
    evidence.push(...lane.subagents.drainEvidence())
  })
  return hostRecords(evidence)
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
    expect(replay('omp-v19-task-subagents.jsonl')).toEqual([
      'Count files in the current directory: succeeded 13008 1',
      'Ping: succeeded 11244 PONG',
      'Refuse: succeeded 11393 Status: aborted Error: refused on purpose'
    ])
  })

  it('ends background subagents from task progress and takes their reply from wait', () => {
    expect(replay('omp-v19-task-subagents-async.jsonl')).toEqual([
      'Ping: succeeded 6745 PONG',
      'Count: succeeded 7636 1'
    ])
  })
})
