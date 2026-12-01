// Fleet-scale stall fix (#51985): AgentSenderPublisher.publish previously stamped and compared every worktree
// scope eagerly on every publish even when only a few worktrees were observed/framed. Guards lazy
// scope materialization and stable revisions for unchanged observed scopes via the public API.
import { describe, expect, it } from 'vitest'
import type { AgentSenderAssociation } from '../../../shared/orchestration/mailbox/agent-sender-associations'
import { AgentSenderPublisher } from './runtime-agent-sender-publication'

function associationsFor(count: number, mutatingSession: string): AgentSenderAssociation[] {
  const rows: AgentSenderAssociation[] = [
    {
      identity: `orca_session_id:${mutatingSession}`,
      paneKey: `chat:${mutatingSession}`,
      worktreeId: 'wt-0',
      sessionId: mutatingSession
    }
  ]
  for (let i = 1; i < count; i += 1) {
    rows.push({
      identity: `orca_session_id:s-${i}`,
      paneKey: `chat:s-${i}`,
      worktreeId: `wt-${i}`,
      sessionId: `s-${i}`
    })
  }
  return rows
}

describe('AgentSenderPublisher lazy scope performance contract', () => {
  it('materializes unobserved scopes lazily on first read while preserving observed scope revisions', () => {
    const owned = new Set(['wt-0', 'wt-1'])
    const publisher = new AgentSenderPublisher((id) => owned.has(id))

    publisher.publish({
      associations: associationsFor(1_000, 's-0-v1'),
      principals: [],
      attachments: []
    })

    // Unobserved worktrees remain discoverable via hasScope() without being eagerly stamped.
    expect(publisher.hasScope('wt-500')).toBe(true)

    const framed0 = publisher.frame('wt-0')
    const framed1 = publisher.frame('wt-1')
    expect(framed1.revision?.revision).toBe(1)

    // Mutate only wt-0 across 5 more publishes (reaching publication revision 6).
    for (let v = 2; v <= 6; v += 1) {
      publisher.publish({
        associations: associationsFor(1_000, `s-0-v${v}`),
        principals: [],
        attachments: []
      })
    }

    // Observed unchanged worktree keeps its exact object reference and revision 1.
    expect(publisher.scope('wt-1')).toBe(framed1)
    expect(publisher.scope('wt-1').revision?.revision).toBe(1)
    // Observed mutated worktree advances to revision 6 and reports as changed.
    expect(publisher.scope('wt-0')).not.toBe(framed0)
    expect(publisher.scope('wt-0').revision?.revision).toBe(6)
    expect(publisher.changedScopes(['wt-0', 'wt-1'])).toEqual(['wt-0'])

    // Lazy contract: wt-500 was never observed until now, so its first scope() read stamps it at
    // current revision 6 (whereas eager publish() would have stamped and frozen it at revision 1).
    const lazy500 = publisher.scope('wt-500')
    expect(lazy500.revision?.revision).toBe(6)
    expect(lazy500.associations).toHaveLength(1)
    expect(lazy500.associations[0]?.sessionId).toBe('s-500')

    // Once observed, wt-500 stays stable across future unrelated publishes.
    publisher.publish({
      associations: associationsFor(1_000, 's-0-v7'),
      principals: [],
      attachments: []
    })
    expect(publisher.scope('wt-500')).toBe(lazy500)
    expect(publisher.scope('wt-500').revision?.revision).toBe(6)
  })
})
