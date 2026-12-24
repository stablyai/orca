import { rmSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { workerMailFixture } from '../../shared/agent-session/orchestration-mail.test-fixture'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import {
  CLAUDE_SESSION,
  makeDeliveryDeps,
  NOW,
  openRunJournal
} from './bot-run-background-work.test-fixture'
import { watchBotTurnEnds } from './bot-run-turn-watch'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

/** A run opens its turn, another message is steered into it, then the turn ends with `answer`. */
async function deliverRun(from: AgentMessageSource | undefined, answer: string) {
  let clock = NOW
  const journal = openRunJournal('chat-example-1', 'claude', () => clock++)
  cleanups.push(() => {
    journal.db.close()
    rmSync(journal.dir, { recursive: true, force: true })
  })
  const turn = claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'turn-1')
  const turnRow = { turnId: 'turn-1', userItemId: agentJournalSubmissionKey('run') }
  const send = journal.admitPrompt('run', 'Run weekly check', 'u-run')
  journal.writeItem(turn, { ...turnRow, kind: 'turn', state: 'running' })
  journal.admitPrompt('other', 'Worker done', 'u-other', { turn, via: 'steer' }, from)
  journal.writeItem(
    { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'answer' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: answer }] },
    { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
  journal.writeItem(turn, { ...turnRow, kind: 'turn', state: 'completed', outcome: 'success' })
  const host = {
    subscribeTurnCompletions: () => () => {},
    subscribe: async () => () => {},
    currentWork: async () => null,
    journalReads: async () => journal.reads
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const watch = watchBotTurnEnds(host as never, { waitForBackgroundWork: true })
  const { posted, deliver } = makeDeliveryDeps()
  const { outputSnapshot, error } = await deliver(await watch.next(send))
  return { posted, output: outputSnapshot?.content, error }
}

const NOT_POSTED =
  "This run's message was answered together with another message, so its result wasn't posted."

it("posts a run's result when a worker reports during its turn", async () => {
  expect(await deliverRun(workerMailFixture(1).from, 'Weekly report: 3 fixes.')).toEqual({
    posted: ['Weekly report: 3 fixes.'],
    output: 'Weekly report: 3 fixes.',
    error: undefined
  })
})

it('says the result is missing when the turn stays silent after the mail', async () => {
  expect(await deliverRun(workerMailFixture(1).from, 'NO_REPLY')).toMatchObject({
    posted: [],
    error: NOT_POSTED
  })
})

it("never posts a turn a person's message was steered into", async () => {
  expect(await deliverRun(undefined, 'Sure, here is what you asked.')).toMatchObject({
    posted: [],
    error: NOT_POSTED
  })
})
