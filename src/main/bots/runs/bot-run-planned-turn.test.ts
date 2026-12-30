import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudeTurnLifecycleIdentity } from '../../claude/structured/turns/claude-turn-lifecycle-item'
import {
  CLAUDE_SESSION,
  makeDeliveryDeps,
  NOW,
  openRunJournal
} from './bot-run-background-work.test-fixture'
import { watchBotTurnEnds } from './bot-run-turn-watch'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

/** Another message is sent while the run's turn is running, so the host plans it into that turn. */
async function deliverRunBesideMessage(
  wentTo: 'own turn' | "run's turn" | 'unrecorded' | 'follow-up turn',
  placed: 'before the run is read' | 'after the run is read',
  said: { own: string[]; followUp?: string[] } = { own: ['Weekly report: 3 fixes.'] },
  { posted, deliver } = makeDeliveryDeps()
) {
  let clock = NOW
  const journal = openRunJournal('chat-example-1', 'claude', () => clock++)
  cleanups.push(() => {
    journal.db.close()
    rmSync(journal.dir, { recursive: true, force: true })
  })
  const runTurn = claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'turn-1')
  const runScope = { kind: 'turn' as const, turnItemId: agentJournalItemKey(runTurn) }
  const runRow = {
    kind: 'turn' as const,
    turnId: 'turn-1',
    userItemId: agentJournalSubmissionKey('run')
  }
  const send = journal.admitPrompt('run', 'Run weekly check', 'u-run')
  journal.writeItem(runTurn, { ...runRow, state: 'running' })
  journal.submitPrompt('other', 'What is on today?', runScope)
  const say = (turn: typeof runTurn, texts: string[]) => {
    for (const [index, text] of texts.entries()) {
      const turnItemId = agentJournalItemKey(turn)
      journal.writeItem(
        { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: `${turnItemId}-answer-${index}` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        { turnScope: { kind: 'turn', turnItemId } }
      )
    }
  }
  say(runTurn, said.own)
  journal.writeItem(runTurn, { ...runRow, state: 'completed', outcome: 'success' })
  const followUp = claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'follow-up')
  if (said.followUp) {
    const row = {
      kind: 'turn' as const,
      turnId: 'follow-up',
      originTurnItemId: runScope.turnItemId
    }
    journal.writeItem(followUp, { ...row, state: 'running' })
    say(followUp, said.followUp)
    journal.writeItem(followUp, { ...row, state: 'completed', outcome: 'success' })
  }
  // Every provider's order: the turn a message opens is recorded before its acceptance.
  const placeOther = () => {
    if (wentTo === 'own turn') {
      journal.writeItem(claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'turn-2'), {
        kind: 'turn',
        turnId: 'turn-2',
        userItemId: agentJournalSubmissionKey('other'),
        state: 'running'
      })
    }
    const turn =
      wentTo === "run's turn" ? runTurn : wentTo === 'follow-up turn' ? followUp : undefined
    const steer = turn && { turn, via: 'steer' as const }
    journal.acceptPrompt('other', 'u-other', steer)
  }
  if (placed === 'before the run is read') {
    placeOther()
  }
  const runRead = Promise.withResolvers<void>()
  let turnEnded = (_event: { type: string; completion: { sessionId: string } }): void => {}
  const host = {
    subscribeTurnCompletions: (listener: { emit: typeof turnEnded }) => {
      turnEnded = listener.emit
      return () => {}
    },
    subscribe: async () => () => {},
    currentWork: async () => null,
    journalReads: async () => ({
      ...journal.reads,
      operationWindow: async (anchors: Parameters<typeof journal.reads.operationWindow>[0]) => {
        const window = await journal.reads.operationWindow(anchors)
        runRead.resolve()
        return window
      }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const watch = watchBotTurnEnds(host as never, { waitForBackgroundWork: true })
  const ended = watch.next(send)
  await runRead.promise
  if (placed === 'after the run is read') {
    placeOther()
    turnEnded({ type: 'completion', completion: { sessionId: send.sessionId } })
  }
  await deliver(await ended)
  return posted
}

describe.each(['before the run is read', 'after the run is read'] as const)(
  'a message planned into the turn and placed %s',
  (placed) => {
    it("posts a run's answer once when the message opened its own turn", async () => {
      expect(await deliverRunBesideMessage('own turn', placed)).toEqual(['Weekly report: 3 fixes.'])
    })

    it.each(["run's turn", 'unrecorded'] as const)(
      'never posts a turn the message may have joined: %s',
      async (wentTo) => {
        expect(await deliverRunBesideMessage(wentTo, placed)).toEqual([])
      }
    )
  }
)

it.each<{
  joined: "run's turn" | 'follow-up turn'
  own: string[]
  followUp?: string[]
  notes: number
}>([
  { joined: "run's turn", own: ['Weekly report: 3 fixes.'], notes: 1 },
  {
    joined: 'follow-up turn',
    own: ['Started.'],
    followUp: ['Weekly report: 3 fixes.'],
    notes: 1
  },
  { joined: "run's turn", own: ['NO_REPLY'], notes: 0 },
  {
    joined: 'follow-up turn',
    own: ['Started.'],
    followUp: ['NO_REPLY', 'You have two meetings.'],
    notes: 0
  },
  { joined: "run's turn", own: ['Started.'], followUp: ['NO_REPLY'], notes: 0 }
])('leaves $notes notes when a message joined the $joined: $own, then $followUp', async (run) => {
  const target = { runsIn: 'new', resultsTo: 'chat', letBotReact: false } as const
  const delivery = makeDeliveryDeps(target)
  let completion: unknown
  const deliver: typeof delivery.deliver = async (ended) =>
    (completion = await delivery.deliver(ended))
  await deliverRunBesideMessage(run.joined, 'before the run is read', run, {
    ...delivery,
    deliver
  })
  expect(completion).toMatchObject({ status: 'completed', outputSnapshot: null })
  expect(delivery.posted).toEqual([])
  expect(delivery.notes).toHaveLength(run.notes)
  for (const note of delivery.notes) {
    expect(note).toMatchObject({
      runId: 'run-1',
      sessionId: 'chat-example-1',
      outcome: 'finished',
      result:
        "This run's message was answered together with another message, so its result wasn't posted."
    })
  }
})
