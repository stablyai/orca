import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { buildAgentSessionBtwSnapshot, buildBtwQuestionPrompt } from './agent-session-btw-snapshot'

function makeItem(
  itemId: string,
  observedAt: number,
  body: AgentJournalRenderItem['body'],
  extra?: Partial<AgentJournalRenderItem>
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt,
    body,
    ...extra
  }
}

describe('buildAgentSessionBtwSnapshot', () => {
  it('captures working turn 1 with live thinking and running tool call elapsed time', () => {
    const journalItems: AgentJournalRenderItem[] = [
      makeItem('u1', 1000, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Run the integration suite and check failures' }]
      }),
      makeItem('t1', 1000, {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'running',
        startedAt: 1000
      })
    ]
    const liveItems: AgentJournalRenderItem[] = [
      makeItem('r1', 2000, {
        kind: 'message',
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'Running pnpm test now' }]
      }),
      makeItem('tc1', 5000, {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'pnpm test:e2e', apiKey: 'secret-value-123' },
        state: 'running'
      })
    ]

    const snapshot = buildAgentSessionBtwSnapshot({
      sessionId: 'sess-1',
      record: { provider: 'claude', model: 'sonnet', title: null },
      journalItems,
      liveItems,
      agentRunning: true,
      now: 50_000
    })

    expect(snapshot.hasActiveTurn).toBe(true)
    expect(snapshot.inFlightTools).toHaveLength(1)
    expect(snapshot.inFlightTools[0]).toMatchObject({
      name: 'Bash',
      state: 'running',
      elapsedMs: 45_000
    })
    expect(snapshot.inFlightTools[0].inputSummary).toContain('[REDACTED]')
    expect(snapshot.inFlightTools[0].inputSummary).not.toContain('secret-value-123')
    expect(snapshot.promptContext).toContain('Run the integration suite and check failures')
    expect(snapshot.promptContext).toContain('Running pnpm test now')
    expect(snapshot.promptContext).toContain('elapsed=45s')
  })

  it('tracks multiple in-flight tool calls across subagents and truncates oversized history', () => {
    const hugeText = 'x'.repeat(5000)
    const journalItems: AgentJournalRenderItem[] = [
      makeItem('u0', 100, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `Earlier turn ${hugeText}` }]
      }),
      makeItem('a0', 200, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: `Earlier reply ${hugeText}` }]
      }),
      makeItem('u1', 1000, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Inspect both modules in parallel' }]
      }),
      makeItem(
        'tc1',
        2000,
        {
          kind: 'tool-call',
          name: 'read_file',
          input: { path: '/repo/a.ts' },
          state: 'running'
        },
        { agentId: 'worker-a' }
      ),
      makeItem('ap1', 3000, {
        kind: 'approval',
        title: 'Approve plan',
        detail: 'Plan approval',
        subject: { kind: 'plan', text: 'Plan approval' },
        options: [],
        resolution: {
          state: 'pending',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }
      })
    ]

    const snapshot = buildAgentSessionBtwSnapshot({
      sessionId: 'sess-2',
      journalItems,
      liveItems: [],
      adapterTail: 'tail-line-1\ntail-line-2',
      now: 13_000
    })

    expect(snapshot.inFlightTools).toHaveLength(2)
    expect(snapshot.inFlightTools[0].agentId).toBe('worker-a')
    expect(snapshot.inFlightTools[1].state).toBe('pending-approval')
    expect(snapshot.promptContext).toContain('[subagent:worker-a]')
    expect(snapshot.promptContext).toContain('## Agent Runtime Log Tail')
    expect(snapshot.promptContext.length).toBeLessThan(8000)

    const prompt = buildBtwQuestionPrompt(snapshot, 'What is currently pending?')
    expect(prompt).toContain('You have NO tools')
    expect(prompt).toContain('What is currently pending?')
  })
})
