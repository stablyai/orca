import { describe, expect, it } from 'vitest'
import type { AgentSessionHistoryPage } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { provePiDialogueSource } from '../../../../pi/rpc/history/rpc-dialogue-source-proof'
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

function proofRows(words: ['user' | 'assistant', string][]) {
  const jsonl = [
    { type: 'session', version: 3, id: 'native-fixture' },
    ...words.map(([role, text], i) => ({
      type: 'message',
      id: `m${i}`,
      parentId: i ? `m${i - 1}` : null,
      message: { role, content: [{ type: 'text', text }] }
    }))
  ]
    .map((value) => JSON.stringify(value))
    .join('\n')
  return provePiDialogueSource(`${jsonl}\n`, `m${words.length - 1}`, 'sample-chat', head)
}

describe('visible dialogue snapshot', () => {
  it('reconstructs all retained pages without exporting reasoning, shortened text or credential-shaped text', async () => {
    const full = row('full-user', 2, 'user', longText)
    const secretShapedText = ['password', 'synthetic-fixture'].join(': ')
    const reader = {
      cursor: async () => head,
      sourceProof: async () =>
        proofRows([
          ['assistant', secretShapedText],
          ['user', longText]
        ]),
      page: async (before?: typeof head) => ({
        ok: true as const,
        page: before
          ? page([row('old', 1, 'assistant', secretShapedText)], false)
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
    expect(snapshot.manifest).toMatchObject({
      complete: true,
      source_count: 3,
      visible_count: 2,
      excluded: { reasoning: 1 },
      last_visible: snapshot.rows[1].slice(0, 3)
    })
    expect(new Date(snapshot.manifest.captured_at).toISOString()).toEqual(
      snapshot.manifest.captured_at
    )
    expect(snapshot.rows.map((entry) => entry.slice(3))).toEqual([
      ['assistant', '[REDACTED]', null, true],
      ['user', longText, null, false],
      [null, null, 'reasoning', false]
    ])
    expect(JSON.stringify(snapshot)).not.toContain('native-fixture')
    expect((await captureVisibleDialogue('sample-chat', reader)).rows).toEqual(snapshot.rows)
  })

  it('refuses partial, substituted, and reset reads rather than certifying a prefix', async () => {
    const short = { ...row('message', 2, 'user', 'preview'), shortened: true as const }
    const ordinary = row('message', 2, 'user', 'original')
    const reader = {
      cursor: async () => head,
      item: async () => null,
      sourceProof: async () => proofRows([['user', 'original']]),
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

  it('masks canonical credential-shaped fixtures and applies the same Unicode no-text policy', async () => {
    const vault = ['hvs', 'Z'.repeat(24)].join('.')
    const labeled = ['client_passwd', 'mixed'.repeat(5)].join(': ')
    const message = `${vault}\n${labeled}\n한글 😺`
    const reader = {
      cursor: async () => head,
      sourceProof: async () => proofRows([['user', message]]),
      item: async () => null,
      page: async () => ({
        ok: true as const,
        page: page(
          [
            row('unicode-space', 1, 'assistant', '\u0085\ufeff'),
            row('message', 2, 'user', message)
          ],
          false
        )
      })
    }
    const snapshot = await captureVisibleDialogue('sample-chat', reader)
    expect(snapshot.manifest).toMatchObject({
      visible_count: 1,
      redacted_visible_count: 1,
      excluded: { no_text: 1 }
    })
    expect(snapshot.rows[1][4]).toBe('[REDACTED]\n[REDACTED]\n한글 😺')
    expect(JSON.stringify(snapshot)).not.toContain(vault)
    expect(JSON.stringify(snapshot)).not.toContain(labeled)

    const interruptedPattern = `h\0${vault.slice(1)}`
    await expect(
      captureVisibleDialogue('sample-chat', {
        ...reader,
        sourceProof: async () => proofRows([['user', interruptedPattern]]),
        page: async () => ({
          ok: true,
          page: page([row('message', 2, 'user', interruptedPattern)], false)
        })
      })
    ).rejects.toThrow('invalid visible text')
  })

  it('fails closed when native text was not captured, page replays or output exceeds its cap', async () => {
    const ordinary = row('message', 2, 'user', 'original')
    const reader = {
      cursor: async () => head,
      sourceProof: async () =>
        proofRows([
          ['user', 'original'],
          ['assistant', 'missing']
        ]),
      item: async () => null,
      page: async () => ({ ok: true as const, page: page([ordinary], false) })
    }
    await expect(captureVisibleDialogue('sample-chat', reader)).rejects.toThrow(
      'Full dialogue snapshot'
    )
    await expect(
      captureVisibleDialogue('sample-chat', {
        ...reader,
        page: async () => ({ ok: true, page: page([ordinary, ordinary], true) })
      })
    ).rejects.toThrow('Full dialogue snapshot')
    const big = row('large', 3, 'user', '긴'.repeat(1_500_000))
    await expect(
      captureVisibleDialogue('sample-chat', {
        ...reader,
        page: async () => ({ ok: true, page: page([big], false) })
      })
    ).rejects.toThrow('Full dialogue snapshot')
  })
})
