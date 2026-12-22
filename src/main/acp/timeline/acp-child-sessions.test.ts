import { describe, expect, it } from 'vitest'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work'
import { createAgentChildWorkAdmission } from '../../../shared/agent-status/child-work/agent-status-child-work-admission'
import { reconcileAgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '../../../shared/agent-status/contracts/agent-status-subject'
import { createAgentStatusStore } from '../../../shared/agent-status/store/agent-status-store'
import { openCodeChildToDescribe } from '../acp-dialects/opencode-child-sessions'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const child = { rootSessionId: 'root', childSessionId: 'child', parentSessionId: 'root' }

describe('OpenCode child sessions', () => {
  it('ends a failed child with its error as the last message', () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const report = (params: Record<string, unknown>, at: number): void => {
      lane.notification('opencode/session/child_update', { ...child, ...params }, at)
    }
    report({ type: 'status', status: 'created' }, 2)
    report({ type: 'status', status: 'running' }, 3)
    report(
      {
        type: 'status',
        status: 'failed',
        error: {
          type: 'provider.rate-limit',
          message: 'Rate limit reached;\ntry again.',
          status: 429
        }
      },
      4
    )
    expect(lane.subagents.drainEvidence().filter((e) => e.type === 'ended')).toEqual([
      expect.objectContaining({ outcome: 'failed', lastMessage: 'Rate limit reached; try again.' })
    ])
  })

  // Recorded in opencode-v2-subagent-rerun.jsonl: OpenCode reruns one child session under the same id.
  it("ends each run with that run's own reply, never an earlier run's", () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const report = (params: Record<string, unknown>, at: number): void => {
      lane.notification('opencode/session/child_update', { ...child, ...params }, at)
    }
    const says = (messageId: string, text: string, at: number): void => {
      report(
        {
          type: 'update',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId,
            content: { type: 'text', text }
          }
        },
        at
      )
    }
    const tool = (toolCallId: string, at: number): void => {
      report(
        {
          type: 'update',
          update: { sessionUpdate: 'tool_call', toolCallId, title: 'sleep', status: 'pending' }
        },
        at
      )
    }
    report({ type: 'status', status: 'created' }, 2)
    report({ type: 'status', status: 'running' }, 3)
    says('msg-1', 'Checking first.', 4)
    tool('call-1', 5)
    says('msg-2', 'FIR', 6)
    says('msg-2', 'ST', 7)
    report({ type: 'status', status: 'completed' }, 8)
    report({ type: 'status', status: 'running' }, 9)
    says('msg-3', 'Looking again.', 10)
    tool('call-2', 11)
    report({ type: 'status', status: 'completed' }, 12)
    report({ type: 'status', status: 'running' }, 13)
    // One OpenCode message can continue after a tool call; its row holds both parts.
    says('msg-4', 'Checking. ', 14)
    tool('call-3', 15)
    says('msg-4', 'THIRD', 16)
    report({ type: 'status', status: 'completed' }, 17)

    const evidence = lane.subagents.drainEvidence()
    const ended = evidence.flatMap((edge) => (edge.type === 'ended' ? [edge] : []))
    expect(ended.map(({ outcome, lastMessage }) => ({ outcome, lastMessage }))).toEqual([
      { outcome: 'succeeded', lastMessage: 'FIRST' },
      { outcome: 'succeeded', lastMessage: undefined },
      { outcome: 'succeeded', lastMessage: 'Checking. THIRD' }
    ])
    // The host keys a saved reply by run, so each run needs its own handle.
    const runs = ended.map((edge) => edge.handle.runId)
    expect(new Set(runs).size).toBe(3)
    expect(runs).not.toContain(undefined)

    // A reattached lane that sees no start must not claim a new run for a child that already ended.
    const reattached = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: OPENCODE_ACP_DIALECT
    })
    reattached.openPrompt('prompt-2', 20)
    reattached.notification(
      'opencode/session/child_update',
      {
        ...child,
        type: 'update',
        update: { sessionUpdate: 'tool_call', toolCallId: 'late', title: 'x' }
      },
      21
    )
    const late = reattached.subagents.drainEvidence()
    expect(late.map((edge) => (edge.type === 'live' ? edge.child.handle.runId : 'other'))).toEqual([
      undefined
    ])
  })

  it('caps a streamed reply without splitting an emoji or refilling past it', () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const report = (params: Record<string, unknown>, at: number): void => {
      lane.notification('opencode/session/child_update', { ...child, ...params }, at)
    }
    const says = (text: string, at: number): void => {
      report(
        {
          type: 'update',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'msg-1',
            content: { type: 'text', text }
          }
        },
        at
      )
    }
    const kept = 'a'.repeat(AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH - 1)
    report({ type: 'status', status: 'created' }, 2)
    report({ type: 'status', status: 'running' }, 3)
    says(kept, 4)
    says('\u{1F600}', 5)
    says('Z tail', 6)
    report({ type: 'status', status: 'completed' }, 7)

    const ended = lane.subagents.drainEvidence().flatMap((e) => (e.type === 'ended' ? [e] : []))
    expect(ended.map(({ lastMessage }) => lastMessage)).toEqual([kept])
  })

  it('adds facts to live and settled children without changing how they ended', () => {
    const parent = makeStructuredAgentStatusSubject(
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: '/folder',
        workspaceKind: 'folder'
      },
      'session-1'
    )
    const store = createAgentStatusStore({ epoch: 'child-facts', mode: 'authority' })
    store.applyMutation({ parent: { subject: parent } })
    let identity = 0
    const admission = createAgentChildWorkAdmission(store, {
      mintChildWorkId: () => `child-${++identity}`
    })
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const reconcile = (
      evidence: Parameters<typeof reconcileAgentChildWorkEvidence>[0]['evidence']
    ) => reconcileAgentChildWorkEvidence({ store, admission, parent, evidence, provider: 'acp' })
    const send = (method: string, params: Record<string, unknown>, at: number) => {
      lane.notification(method, params, at)
      reconcile(lane.subagents.drainEvidence())
      return store.getChildren(parent)
    }
    const status = (childSessionId: string, state: string, at: number) =>
      send(
        'opencode/session/child_update',
        { ...child, childSessionId, type: 'status', status: state },
        at
      )
    const facts = (childSessionId: string, totalTokens: number, at: number) =>
      send(
        'orca/opencode/child_facts',
        { rootSessionId: 'root', childSessionId, model: 'model-a', effort: 'high', totalTokens },
        at
      )

    expect(facts('unknown', 5, 2)).toEqual([])
    status('child', 'running', 3)
    // A model read before OpenCode saved any tokens must not show a total of 0.
    const [modelled] = send(
      'orca/opencode/child_facts',
      { rootSessionId: 'root', childSessionId: 'child', model: 'model-a', totalTokens: 0 },
      3
    )
    expect(modelled).toMatchObject({ model: 'model-a' })
    expect(modelled.totalTokens).toBeUndefined()
    expect(facts('child', 10, 4)).toMatchObject([
      { membership: 'live', model: 'model-a', effort: 'high', totalTokens: 10 }
    ])
    send(
      'opencode/session/child_update',
      {
        ...child,
        type: 'update',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg-1',
          content: { type: 'text', text: 'done' }
        }
      },
      4
    )
    const [ended] = status('child', 'completed', 5)
    expect(ended.lastMessage).toBe('done')
    const [updated] = facts('child', 100_000, 6)
    expect(updated).toEqual({ ...ended, totalTokens: 100_000, revision: updated.revision })
    // Cumulative: a late, lower report never shrinks the total.
    expect(facts('child', 99_999, 7)[0].totalTokens).toBe(100_000)
    // Nothing new commits nothing, whether repeated or partial.
    expect(facts('child', 100_000, 7)[0].revision).toBe(updated.revision)
    // Stored text is normalized and an unusable total dropped, so neither counts as new.
    const unnormalized = send(
      'orca/opencode/child_facts',
      {
        rootSessionId: 'root',
        childSessionId: 'child',
        model: ' model-a ',
        effort: ' high ',
        totalTokens: 100_000.5
      },
      7
    )
    expect(unnormalized[0].revision).toBe(updated.revision)
    const partial = send(
      'orca/opencode/child_facts',
      { rootSessionId: 'root', childSessionId: 'child' },
      7
    )
    expect(partial[0]).toEqual(facts('child', 1, 7)[0])
    expect(partial[0]).toMatchObject({
      model: 'model-a',
      effort: 'high',
      revision: updated.revision
    })

    const stopped = status('other', 'running', 8)[1]
    reconcile([
      {
        type: 'stop-acknowledged',
        observedAt: 9,
        childWorkId: stopped.childWorkId,
        handleId: 'other',
        invocation: stopped.invocation
      }
    ])
    expect(facts('other', 7, 10)[1]).toMatchObject({
      outcome: 'cancelled',
      outcomeBasis: 'stop-acknowledged',
      settledAt: 9,
      totalTokens: 7
    })

    const relabel = (labels: { model?: string; effort?: string }) =>
      send(
        'orca/opencode/child_facts',
        { rootSessionId: 'root', childSessionId: 'child', ...labels },
        11
      )[0]
    const relaxed = relabel({ effort: 'low' })
    expect(relaxed).toMatchObject({ model: 'model-a', effort: 'low' })
    expect(relabel({ model: ' ', effort: '' }).revision).toBe(relaxed.revision)
    const long = relabel({ model: 'm'.repeat(513) })
    expect(long.model).toBe('m'.repeat(512))
    expect(relabel({ model: 'm'.repeat(513) }).revision).toBe(long.revision)
  })
})

describe('OpenCode child read triggers', () => {
  const trigger = (params: Record<string, unknown>) =>
    openCodeChildToDescribe('_opencode/session/child_update', { ...child, ...params })
  const asked = { rootSessionId: 'root', childSessionId: 'child' }

  it.each(['running', 'completed', 'failed', 'interrupted'])('reads on %s', (status) => {
    expect(trigger({ type: 'status', status })).toEqual(asked)
  })

  it('reads on a new tool call only, and never on a replay', () => {
    const update = (sessionUpdate: string) => ({ type: 'update', update: { sessionUpdate } })
    expect(trigger(update('tool_call'))).toEqual(asked)
    expect(trigger(update('tool_call_update'))).toBeUndefined()
    expect(trigger(update('agent_message_chunk'))).toBeUndefined()
    expect(trigger({ type: 'status', status: 'created' })).toBeUndefined()
    expect(trigger({ type: 'status', status: 'unheard-of' })).toBeUndefined()
    expect(trigger({ ...update('tool_call'), _meta: { isReplay: true } })).toBeUndefined()
  })
})
