import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  journalDomainOutlineSource,
  type JournalOutlineSource
} from './journal-domain-outline-source'
import { journalOutlineEntries } from './journal-domain-outline'
import { RESTART_CONTINUATION_INSTRUCTIONS } from '../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

describe('journalDomainOutlineSource', () => {
  it('never leaves a lone surrogate when outlineBlocks clips text at 320 code units', () => {
    const prefix = 'a'.repeat(319)
    const item: AgentJournalRenderItem = {
      itemId: 'user-1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `${prefix}🟢 /Users/me/Code Projects/ 🟢 Julian HQ` }]
      }
    }

    const raw = journalDomainOutlineSource(item)
    expect(raw).not.toBeNull()
    const parsed: JournalOutlineSource = JSON.parse(raw!)
    const block = parsed.message?.blocks[0]
    expect(block?.type).toBe('text')
    if (block?.type === 'text') {
      expect(/[\uD800-\uDFFF]/u.test(block.text)).toBe(false)
      expect(block.text).toBe(prefix)
    }
  })

  it("gives Orca's restart resume instruction no outline entry, even clipped in its stored row", () => {
    const user = (itemId: string, sequence: number, text: string): AgentJournalRenderItem => ({
      itemId,
      revision: 1,
      sequence,
      observedAt: sequence,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
    })
    // The longest wording is stored clipped; the shortest whole.
    const sources = [
      user('u1', 1, 'Draft the release notes.'),
      user('r1', 2, RESTART_CONTINUATION_INSTRUCTIONS.at(-1)!),
      user('u2', 3, 'Run the fixtures again.'),
      user('r2', 4, RESTART_CONTINUATION_INSTRUCTIONS[0]!),
      // A message that only starts like a long wording is stored whole, so it is the user's own.
      user('u3', 5, RESTART_CONTINUATION_INSTRUCTIONS.at(-1)!.slice(0, 300))
    ].map((item): JournalOutlineSource => JSON.parse(journalDomainOutlineSource(item)!))

    expect(journalOutlineEntries(sources, []).map((entry) => entry.itemId)).toEqual([
      'u1',
      'u2',
      'u3'
    ])
  })
})
