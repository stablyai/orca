import { expect, it } from 'vitest'
import { compareVibeRewindHistory, prepareVibeRewind } from './vibe-native-checkpoints'
import type { VibeObject } from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'

it('resolves Orca turn identities and rewinds before the original input after steering', async () => {
  const turns = [
    { id: 'native1', inputEntryId: 'steering-message', status: 'completed' },
    { id: 'native2', inputEntryId: 'prompt:second', status: 'completed' }
  ]
  const history = [
    { id: 'prompt:first', turnId: 'native1', type: 'message', role: 'user' },
    { id: 'steering-message', turnId: 'native1', type: 'message', role: 'user' }
  ]
  const request = async (method: string) => ({
    items: method === 'session/turns/list' ? turns : history
  })
  expect(await prepareVibeRewind(request, 'session', 'p:session:prompt%3Afirst')).toEqual({
    ok: true,
    entryId: 'prompt:first',
    revert: {
      threadId: 'session',
      beforeTurnId: 'p:session:prompt%3Afirst',
      keptTurnId: null,
      historyDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      keptHistoryDigest: expect.stringMatching(/^[a-f0-9]{64}$/)
    }
  })
  expect(await prepareVibeRewind(request, 'another', 'p:session:prompt%3Afirst')).toEqual({
    ok: false,
    reason: 'invalid-target'
  })
  turns[1].status = 'in_progress'
  expect(await prepareVibeRewind(request, 'session', 'p:session:prompt%3Afirst')).toEqual({
    ok: false,
    reason: 'busy'
  })
})

it('confirms the saved prefix only with its ordered results, outcomes, notices and matching new marker', async () => {
  const marker = (id: string, time: number) => ({
    type: 'checkpoint',
    kind: 'rewind',
    message: 'Conversation rewound',
    id: `checkpoint-rewind-${id}`,
    sessionId: 'session',
    turnId: null,
    inputEntryId: null,
    relatedEntryId: null,
    generationStatus: 'completed',
    createdAt: time,
    updatedAt: time,
    details: { entryId: id, inplace: true, restoreFiles: false }
  })
  const prior = marker('previous', 1)
  const result = {
    id: 'child',
    type: 'agent_result',
    turnId: 'one',
    outcome: 'completed',
    output: 'Done'
  }
  const callback = {
    id: 'question',
    type: 'callback',
    state: { status: 'answered', output: { type: 'user_input', result: { answer: 'Allow' } } },
    turnId: 'one'
  }
  const reply = {
    id: 'answer',
    type: 'message',
    role: 'assistant',
    turnId: 'one',
    outcome: { type: 'committed' }
  }
  const notice = {
    id: 'retained',
    type: 'notice',
    detail: { kind: 'goal', event: 'paused' },
    turnId: 'one',
    createdAt: 9
  }
  const boundary = { id: 'selected', type: 'message', role: 'user', turnId: 'two', createdAt: 7 }
  const ownedByRemovedTurn = { ...notice, id: 'continued', turnId: 'two', createdAt: 6 }
  const tied = { ...notice, id: 'tied', turnId: null, createdAt: 7 }
  const hook = {
    type: 'notice',
    detail: { kind: 'hook_completed', scope: 'pre_agent' },
    turnId: null
  }
  const earlierHook = { ...hook, id: 'earlier-hook' }
  const selectedHook = { ...hook, id: 'selected-hook', turnId: 'two' }
  const legacyHook = { ...hook, id: 'legacy-hook' }
  const source = [
    prior,
    callback,
    result,
    reply,
    notice,
    earlierHook,
    selectedHook,
    ownedByRemovedTurn,
    legacyHook,
    tied,
    boundary
  ]
  const prepared = await prepareVibeRewind(
    async (method) => ({ items: method === 'session/history/list' ? source : [] }),
    'session',
    'selected'
  )
  if (!prepared.ok) {
    throw new Error('Expected prepared rewind')
  }
  const compare = (history: VibeObject[]) =>
    compareVibeRewindHistory(
      history,
      prepared.revert.historyDigest,
      prepared.revert.keptHistoryDigest
    )
  const latest = marker('selected', 10)
  const kept = [prior, callback, result, reply, notice, earlierHook, latest]
  expect(compare(source)).toEqual({ ok: false, unchanged: true })
  expect(compare(kept)).toEqual({ ok: true, unchanged: false })
  for (const damaged of [
    source.filter((row) => row !== result),
    kept.filter((row) => row !== result),
    kept.map((row) => (row === result ? { ...row, output: 'Different' } : row)),
    kept.map((row) => (row === reply ? { ...row, outcome: { type: 'discarded' } } : row)),
    kept.map((row) => (row === callback ? { ...row, state: { status: 'cancelled' } } : row)),
    kept.filter((row) => row !== notice),
    [prior, result, callback, reply, notice, earlierHook, latest],
    kept.filter((row) => row !== earlierHook),
    [...kept.slice(0, -1), selectedHook, latest],
    kept.filter((row) => row !== prior),
    kept.map((row) => (row === prior ? marker('previous', 2) : row)),
    kept.slice(0, -1),
    [...kept.slice(0, -1), marker('different', 10)],
    [...kept.slice(0, -1), { ...latest, updatedAt: 11 }],
    [...kept.slice(0, -1), { ...latest, details: { ...latest.details, restoreFiles: true } }]
  ]) {
    expect(compare(damaged)).toEqual({ ok: false, unchanged: false })
  }
})
