import { rmSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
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
import { watchBotTurnEnds } from '../bot-run-turn-watch'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

/** Another message is sent while the run's turn is running, so the host plans it into that turn. */
async function deliverRunBesideMessage(wentTo: 'own turn' | "run's turn" | 'unrecorded') {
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
  const steer = wentTo === "run's turn" ? { turn: runTurn, via: 'steer' as const } : undefined
  journal.admitPrompt('other', 'What is on today?', 'u-other', steer, runScope)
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
  if (wentTo === 'own turn') {
    journal.writeItem(claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'turn-2'), {
      kind: 'turn',
      turnId: 'turn-2',
      userItemId: agentJournalSubmissionKey('other'),
      state: 'running'
    })
  }
  const host = {
    subscribeTurnCompletions: () => () => {},
    subscribe: async () => () => {},
    currentWork: async () => null,
    journalReads: async () => journal.reads
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const watch = watchBotTurnEnds(host as never, { waitForBackgroundWork: true })
  const { posted, deliver } = makeDeliveryDeps()
  await deliver(await watch.next(send))
  return posted
}

it("posts a run's answer once when a message planned into its turn opened its own", async () => {
  expect(await deliverRunBesideMessage('own turn')).toEqual(['Weekly report: 3 fixes.'])
})

it.each(["run's turn", 'unrecorded'] as const)(
  'never posts a turn another message may have joined: %s',
  async (wentTo) => {
    expect(await deliverRunBesideMessage(wentTo)).toEqual([])
  }
)
