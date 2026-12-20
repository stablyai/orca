import { expect, it } from 'vitest'
import { parseJournalRow } from '../durable-rows/journal-row-schema'
import { admitOutcomeFormat1 } from './journal-outcome-format-1'
import fixture from './__fixtures__/journal-outcome-format-1.json'

it('replays a dispatched Home pick from retained history without a live queue', () => {
  const [key, card] = fixture.expected.queue.cards[0]
  const [id, submission] = fixture.expected.submissions[0]
  if (typeof card === 'string' || typeof submission === 'string') {
    throw new Error('Expected a dispatched card and its submission')
  }
  const targetSelection = {
    agent: 'codex',
    options: { model: 'model-a' },
    botChatOnly: true,
    modelLabel: 'Model A',
    changedBy: { via: 'cli', at: 1002 }
  }
  const row = {
    v: 4,
    kind: 'submission',
    epoch: 'epoch-1',
    seq: 3,
    fence: 1,
    ts: 1003,
    providerHandle: { kind: 'codex', threadId: 'thread-1' },
    clientMessageId: id,
    payloadFingerprint: submission.payloadFingerprint,
    body: card.body,
    queuedMessageId: key,
    targetSelection
  }
  expect(parseJournalRow(JSON.stringify(row))).toMatchObject({
    ok: true,
    row: { targetSelection, body: card.body }
  })
  for (const [field, entryKey, value] of [
    ['queue.cards', key, card],
    ['submissions', id, submission]
  ] as const) {
    const kept = [entryKey, { ...value, targetSelection }]
    expect(
      admitOutcomeFormat1({
        field,
        key: JSON.stringify(entryKey),
        json: JSON.stringify(kept),
        deleted: false
      })
    ).toEqual({ entryKey, kept })
  }
})
