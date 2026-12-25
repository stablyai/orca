import { expect, it } from 'vitest'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

type Turn = [id: string, outcome?: 'success' | 'failure']

/** A feed on one chat, with who heard each end. */
function chat() {
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location: { kind: 'local' } } }]]) as never,
    now: () => 10,
    readStatusState: async () => null,
    readChildWork: () => []
  })
  const heard: string[] = []
  for (const [id, hears] of [
    ['plain', {}],
    ['held', { includeHeld: true }],
    [
      'replies',
      {
        includeHeld: true,
        onReplyWaits: (_: string, turnId: string) => void heard.push(`waits:${turnId}`)
      }
    ]
  ] as const) {
    feed.subscribe({
      id,
      ...hears,
      emit: (event) => {
        if (event.type === 'completion') {
          heard.push(`${id}:${event.completion.turnId}:${event.completion.outcome}`)
        }
      }
    })
  }
  const body = ([turnId, outcome]: Turn) => ({
    kind: 'turn',
    turnId,
    state: outcome ? 'completed' : 'running',
    ...(outcome ? { outcome } : {})
  })
  const commit = (...turns: Turn[]) => {
    const items = turns.map((turn) => ({ itemId: turn[0], body: body(turn) }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields read here.
    feed.replyEnds.noteCommit('chat', { publication: { items } } as unknown as JournalWriterCommit)
  }
  let sequence = 0
  /** The status after those commits, which names only the newest turn. */
  const observe = (latest: Turn, rest: object = {}, options?: { historical: true }) => {
    const { turnId: id, state: turnState, outcome = null } = body(latest)
    const read = {
      latestRequest: { kind: 'turn', id, turnState, outcome },
      owesWork: false,
      pendingPromptIds: [],
      summary: { status: outcome ? 'idle' : 'working' },
      ...rest
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
    const state = read as unknown as StructuredAgentSessionStatusState
    feed.observeProjection('chat', { epoch: 'e', sequence: (sequence += 1), state }, options)
  }
  return { feed, heard, commit, observe }
}

it('says a reply waits while a sent message may join it, then tells it once the next turn opens', () => {
  const { heard, commit, observe } = chat()
  observe(['a'])
  commit(['a', 'success'])
  observe(['a', 'success'], { owesWork: true })
  // A late rewrite of the ended row is no second end.
  commit(['a', 'success'])
  observe(['a', 'success'], { owesWork: true })
  // Nor does a goal that starts meanwhile decide it; the goal's next turn does.
  observe(['a', 'success'], { goalContinues: true })
  expect(heard).toEqual(['waits:a'])
  commit(['b'])
  observe(['b'], { goalContinues: true })
  expect(heard).toEqual(['waits:a', 'replies:a:success'])
})

it('tells a waiting reply once in the ordinary announcement when the message joined it', () => {
  const { heard, commit, observe } = chat()
  observe(['a'])
  commit(['a', 'success'])
  observe(['a', 'success'], { owesWork: true })
  observe(['a', 'success'])
  const announced = ['waits:a', 'plain:a:success', 'held:a:success', 'replies:a:success']
  expect(heard).toEqual(announced)
  // Nor does a message sent after it was announced tell it again.
  observe(['a', 'success'], { owesWork: true })
  commit(['b'])
  observe(['b'])
  expect(heard).toEqual(announced)
})

it('tells a waiting reply once when a goal starts and stops before another turn opens', () => {
  const { heard, commit, observe } = chat()
  const announced = ['waits:a', 'plain:a:success', 'held:a:success', 'replies:a:success']
  observe(['a'])
  commit(['a', 'success'])
  observe(['a', 'success'], { owesWork: true })
  observe(['a', 'success'], { goalContinues: true })
  expect(heard).toEqual(['waits:a'])
  // An open prompt announces the end although the goal goes on.
  observe(['a', 'success'], { goalContinues: true, summary: { status: 'attention' } })
  expect(heard).toEqual(announced)
  observe(['a', 'success'])
  commit(['b'])
  observe(['b'])
  expect(heard).toEqual(announced)
})

it('still tells a waiting reply when its chat is restored', () => {
  const { heard, commit, observe } = chat()
  observe(['a'])
  commit(['a', 'success'])
  observe(['a', 'success'], { owesWork: true })
  observe(['b'], {}, { historical: true })
  expect(heard).toEqual(['waits:a', 'replies:a:success'])
})

it('tells a reply that ended as the next turn opened, before that turn ends', () => {
  const { heard, commit, observe } = chat()
  observe(['a'])
  commit(['a', 'success'])
  commit(['b'])
  observe(['b'])
  // A late rewrite of the ended row is no second end.
  commit(['a', 'success'])
  commit(['b', 'success'])
  observe(['b', 'success'])
  expect(heard).toEqual([
    'replies:a:success',
    'plain:b:success',
    'held:b:success',
    'replies:b:success'
  ])
})

it('stays silent for a turn still running, a failed one, a goal, a restored chat and a closed one', () => {
  const { feed, heard, commit, observe } = chat()
  observe(['running'])
  commit(['failed'])
  observe(['failed'])
  commit(['failed', 'failure'], ['goal'])
  observe(['goal'])
  commit(['goal', 'success'], ['next'])
  observe(['next'], { goalContinues: true })
  commit(['next', 'success'], ['later'])
  observe(['later'], {}, { historical: true })
  commit(['later', 'success'], ['last'])
  feed.forget('chat')
  observe(['last'])
  expect(heard).toEqual([])
})
