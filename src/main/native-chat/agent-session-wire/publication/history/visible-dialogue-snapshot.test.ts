import { describe, expect, it } from 'vitest'
import type { AgentSessionHistoryPage } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { captureVisibleDialogue } from './visible-dialogue-snapshot'

const head = { epoch: 'test-epoch', sequence: 9 }
const oldest = { epoch: head.epoch, sequence: 2 }
const longText = '한글 😺\n'.repeat(1100)

function row(
  id: string,
  sequence: number,
  role: 'assistant' | 'reasoning' | 'user',
  text: string
): AgentJournalRenderItem {
  return {
    itemId: id,
    sequence,
    revision: 1,
    observedAt: 0,
    body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
  }
}

function page(items: AgentJournalRenderItem[], hasOlder: boolean): AgentSessionHistoryPage {
  return {
    sessionId: 'sample-chat',
    epoch: head.epoch,
    direction: hasOlder ? 'tail' : 'before',
    items,
    hasOlder,
    hasNewer: false,
    liveCursor: head,
    removedItemIds: [],
    submissions: [],
    window: { oldest: null, newest: null, nextCursor: oldest }
  }
}

describe('visible dialogue snapshot', () => {
  it('reconstructs all retained pages without exporting reasoning, shortened text or credential-shaped text', async () => {
    const full = row('full-user', 2, 'user', longText)
    const reader = {
      cursor: async () => head,
      page: async (before?: typeof head) => ({
        ok: true as const,
        page: before
          ? page([row('old', 1, 'assistant', ['password', 'synthetic-fixture'].join(': '))], false)
          : page(
              [
                { ...full, shortened: true as const },
                row('private', 4, 'reasoning', 'private fixture')
              ],
              true
            )
      }),
      item: async () => full
    }
    const snapshot = await captureVisibleDialogue('sample-chat', reader)
    expect(snapshot.manifest).toMatchObject({ complete: true, source_count: 3, visible_count: 2 })
    expect(snapshot.rows.map((entry) => entry.slice(3))).toEqual([
      ['assistant', '[REDACTED]'],
      ['user', longText],
      [null, null]
    ])
    expect(await captureVisibleDialogue('sample-chat', reader)).toEqual(snapshot)
  })

  it('refuses partial, substituted, and reset reads rather than certifying a prefix', async () => {
    const short = { ...row('message', 2, 'user', 'preview'), shortened: true as const }
    const ordinary = row('message', 2, 'user', 'original')
    const reader = {
      cursor: async () => head,
      item: async () => null,
      page: async () => ({ ok: true as const, page: page([short], false) })
    }
    await expect(captureVisibleDialogue('sample-chat', reader)).rejects.toThrow(
      'Full dialogue snapshot'
    )
    await expect(captureVisibleDialogue('different-chat', reader)).rejects.toThrow(
      'Full dialogue snapshot'
    )
    await expect(
      captureVisibleDialogue('sample-chat', {
        ...reader,
        cursor: async () => ({ ...head, epoch: 'reset-epoch' }),
        page: async () => ({ ok: true, page: page([ordinary], false) })
      })
    ).rejects.toThrow('Full dialogue snapshot')
    await expect(
      captureVisibleDialogue('sample-chat', {
        ...reader,
        page: async () => ({ ok: true, page: page([ordinary], true) })
      })
    ).rejects.toThrow('Full dialogue snapshot')
  })
})
