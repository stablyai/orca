import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  journalDomainOutlineSource,
  type JournalOutlineSource
} from './journal-domain-outline-source'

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
})
