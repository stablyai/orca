import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { LiveBackgroundWorkListener } from '../../../shared/agent-status/child-work/agent-background-work'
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
afterEach(() => {
  vi.useRealTimers()
  cleanups.splice(0).forEach((cleanup) => cleanup())
})

/** Another message is sent while the run's turn is running, so the host plans it into that turn. */
async function deliverRunBesideMessage(
  wentTo:
    | 'own turn'
    | "run's turn"
    | 'unrecorded'
    | 'during read'
    | 'after read'
    | 'late steer'
    | 'steer after background'
    | 'repeated completion'
    | 'work during verification'
    | 'work during cursor'
    | 'restated work'
    | 'work after clear'
    | 'cursor replay'
    | 'steer during cursor'
    | 'steer after initial question'
    | 'question during recheck'
) {
  vi.useFakeTimers()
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
  function openOtherTurn() {
    const other = claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'turn-2')
    journal.writeItem(other, {
      kind: 'turn',
      turnId: 'turn-2',
      userItemId: agentJournalSubmissionKey('other'),
      state: 'running'
    })
    journal.writeItem(
      { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'other-answer' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Today is Friday.' }] },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(other) } }
    )
    journal.writeItem(other, {
      kind: 'turn',
      turnId: 'turn-2',
      userItemId: agentJournalSubmissionKey('other'),
      state: 'completed',
      outcome: 'success'
    })
  }
  if (wentTo === 'own turn') {
    openOtherTurn()
  }
  function steerRun() {
    journal.admitPrompt(
      'third',
      'One more thing',
      'u-third',
      { turn: runTurn, via: 'steer' },
      runScope
    )
  }
  let notify = (_turnId?: string): void => {}
  let replay = (): void => {}
  let firstCursor = true
  let asking = false
  let background = wentTo === 'steer after background'
  const workRace =
    wentTo === 'work during verification' ||
    wentTo === 'restated work' ||
    wentTo === 'work after clear'
  const cursorRace =
    wentTo === 'cursor replay' ||
    wentTo === 'steer during cursor' ||
    wentTo === 'work during cursor'
  const activeWork = () =>
    wentTo === 'restated work'
      ? { count: 0, blocking: false, owedTo: new Set([runScope.turnItemId]) }
      : { count: 1, blocking: true }
  let startedWork = false
  let restarted = false
  let reportWork: LiveBackgroundWorkListener = () => {}
  function startWork() {
    restarted = startedWork
    startedWork = true
    background = true
    reportWork(send.sessionId, activeWork())
    setTimeout(() => {
      background = false
      reportWork(send.sessionId, { count: 0, blocking: false })
    }, 50)
  }
  let steered = false
  let reads = 0
  const host = {
    subscribeTurnCompletions: (listener: { emit: (event: unknown) => void }) => {
      notify = (turnId = 'turn-2') => {
        const event = {
          type: 'completion',
          completion: {
            sessionId: send.sessionId,
            turnId,
            journalCursor: journal.cursor()
          }
        }
        replay = () => listener.emit(event)
        replay()
      }
      return () => {}
    },
    subscribe: async () => () => {},
    currentWork: async () => {
      // The watch already read the completed turn, but is still checking for live questions.
      reads += 1
      if (wentTo === 'question during recheck' && reads === 1) {
        notify('turn-1')
      }
      if (
        (wentTo === 'steer after initial question' && reads === 1) ||
        (wentTo === 'question during recheck' && reads === 2)
      ) {
        asking = true
        setTimeout(() => {
          asking = false
          notify('turn-1')
        }, 50)
        setTimeout(openOtherTurn, wentTo === 'question during recheck' ? 75 : 25)
      }
      if (asking) {
        return {
          actionablePrompts: () => [
            { turnScope: runScope, body: { kind: 'question', resolution: { state: 'pending' } } }
          ]
        }
      }
      if (reads === 1 && (wentTo === 'during read' || wentTo === 'late steer')) {
        openOtherTurn()
        notify()
        notify()
      } else if (reads === 1 && wentTo === 'after read') {
        setTimeout(openOtherTurn, 0)
      } else if (workRace || wentTo === 'repeated completion' || cursorRace) {
        if (reads === 1) {
          setTimeout(openOtherTurn, 75)
        } else if (!workRace || reads === 2) {
          notify()
        } else if (wentTo === 'restated work' && reads === 4) {
          reportWork(send.sessionId, activeWork())
        }
      } else if (reads === 1 && background) {
        openOtherTurn()
        notify()
        setTimeout(() => {
          background = false
          reportWork(send.sessionId, { count: 0, blocking: false })
        }, 500)
      } else if (
        !steered &&
        (wentTo === 'late steer' ||
          wentTo === 'steer after initial question' ||
          (wentTo === 'steer after background' && !background))
      ) {
        steered = true
        steerRun()
        notify('turn-1')
      }
      return null
    },
    journalReads: async () => ({
      ...journal.reads,
      cursor: async () => {
        const head = await journal.reads.cursor()
        if (firstCursor && cursorRace) {
          firstCursor = false
          if (wentTo === 'work during cursor') {
            startWork()
          } else {
            if (wentTo === 'steer during cursor') {
              steerRun()
            }
            replay()
          }
        }
        return head
      }
    }),
    reads: {
      readBackgroundWork: () => {
        const restart = wentTo === 'work after clear' && startedWork && !background && !restarted
        if ((workRace && reads === 3 && !startedWork) || (restart && reads === 6)) {
          // Start work after the empty sample, without advancing the journal.
          queueMicrotask(startWork)
        }
        return background ? activeWork() : undefined
      },
      subscribeBackgroundWork: (listener: LiveBackgroundWorkListener) => {
        reportWork = listener
        return () => {}
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const watch = watchBotTurnEnds(host as never, { waitForBackgroundWork: true })
  const { posted, deliver } = makeDeliveryDeps()
  const end = watch.next(send).then((answer) => ({ answer, background, startedWork, restarted }))
  await vi.runAllTimersAsync()
  const settled = await end
  if (workRace || wentTo === 'work during cursor') {
    expect(settled).toMatchObject({
      startedWork: true,
      background: false,
      restarted: wentTo === 'work after clear'
    })
  }
  const result = await deliver(settled.answer)
  return { posted, status: result.status, snapshot: result.outputSnapshot?.content ?? null }
}

it.each([
  'own turn',
  'during read',
  'after read',
  'repeated completion',
  'work during verification',
  'work during cursor',
  'restated work',
  'work after clear',
  'question during recheck'
] as const)(
  "posts only the run's answer once when the other message opens its own turn: %s",
  async (wentTo) => {
    expect(await deliverRunBesideMessage(wentTo)).toEqual({
      posted: ['Weekly report: 3 fixes.'],
      status: 'completed',
      snapshot: 'Weekly report: 3 fixes.'
    })
  }
)

it.each([
  "run's turn",
  'unrecorded',
  'late steer',
  'steer after background',
  'steer after initial question'
] as const)('never posts a turn another message may have joined: %s', async (wentTo) => {
  expect(await deliverRunBesideMessage(wentTo)).toEqual({
    posted: [],
    status: 'completed',
    snapshot: null
  })
})

it('distinguishes a completion replay from a steer behind the same hint during cursor verification', async () => {
  expect(await deliverRunBesideMessage('cursor replay')).toEqual({
    posted: ['Weekly report: 3 fixes.'],
    status: 'completed',
    snapshot: 'Weekly report: 3 fixes.'
  })
  expect(await deliverRunBesideMessage('steer during cursor')).toEqual({
    posted: [],
    status: 'completed',
    snapshot: null
  })
})
