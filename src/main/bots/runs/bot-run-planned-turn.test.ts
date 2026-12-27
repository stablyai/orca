import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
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
  wentTo: 'own turn' | "run's turn" | 'unrecorded',
  placed: 'before the run is read' | 'after the run is read'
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
  journal.writeItem(
    { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'answer' },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Weekly report: 3 fixes.' }]
    },
    { turnScope: runScope }
  )
  journal.writeItem(runTurn, { ...runRow, state: 'completed', outcome: 'success' })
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
    const steer = wentTo === "run's turn" ? { turn: runTurn, via: 'steer' as const } : undefined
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
  const { posted, deliver } = makeDeliveryDeps()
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
