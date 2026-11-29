import { expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConversationEvent } from './external-conversation-events'
import {
  ConversationWorkers,
  conversationWorkerActivities,
  type ConversationWorkerAnswer,
  type ConversationWorkerView
} from './external-conversation-workers'

const link: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T1:C1:1.0:U0BOT',
  sessionId: 'chat-1',
  agent: 'claude',
  paneKey: 'pane',
  bot: { kind: 'bot', botId: 'bot-1' },
  createdAt: 0
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

it('reads a lead waiting on its own open workers as idle with helpers running', async () => {
  const activities = await conversationWorkerActivities(
    {
      workers: {
        read: async () =>
          new Map([
            [
              'chat-1',
              [
                // A worker that ended its turn to wait on the helpers it started.
                {
                  state: 'working',
                  activity: 'done',
                  pendingQuestion: false,
                  helpersRunning: true,
                  chatSessionId: 'lead-chat'
                },
                // A terminal worker has no chat here.
                { state: 'working', activity: 'working', pendingQuestion: true },
                // A finished worker's open helpers don't count: it no longer waits on them.
                {
                  state: 'completed',
                  activity: 'done',
                  pendingQuestion: false,
                  helpersRunning: true,
                  chatSessionId: 'done-chat'
                }
              ] as const
            ]
          ])
      }
    },
    [link]
  )
  // Each running worker's chat, in order; a finished one's never counts.
  expect(activities?.get('chat-1')).toEqual({
    activity: 'idle',
    helpersRunning: true,
    liveSessions: ['lead-chat', null]
  })
  const finished = await conversationWorkerActivities(
    {
      workers: {
        read: async () =>
          new Map([
            [
              'chat-1',
              [
                {
                  state: 'completed',
                  activity: 'done',
                  pendingQuestion: false,
                  helpersRunning: true
                }
              ] as const
            ]
          ])
      }
    },
    [link]
  )
  expect(finished?.get('chat-1')).toEqual({
    activity: 'none',
    helpersRunning: false,
    liveSessions: []
  })
})

it("tells a watch's first read even when nothing runs, since an earlier process may have said otherwise", async () => {
  const events: ConversationEvent[] = []
  const workers = new ConversationWorkers({
    now: () => 1_000,
    setTimer: () => ({ cancel: () => {} }),
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => events.push(event),
    workerActivities: async () =>
      new Map([['chat-1', { activity: 'none', helpersRunning: false, liveSessions: [] }]])
  })
  await workers.check('pane', 'watch')
  await workers.check('pane', 'poll')
  expect(events).toEqual([
    {
      kind: 'workers',
      conversation: { source: 'slack', externalId: link.externalId },
      paneKey: 'pane',
      worktreeId: 'wt',
      running: false
    }
  ])
})

it('tells the watcher each read with its turn end, and emits running changes as before', async () => {
  let now = 1_000
  const answers: ConversationWorkerAnswer[] = [
    { activity: 'working', helpersRunning: false, liveSessions: ['w1'] },
    { activity: 'idle', helpersRunning: true, liveSessions: ['w1'] },
    'unread',
    { activity: 'none', helpersRunning: false, liveSessions: [] }
  ]
  const events: ConversationEvent[] = []
  const views: [ConversationWorkerView, string[]][] = []
  const workers = new ConversationWorkers({
    now: () => now,
    setTimer: () => ({ cancel: () => {} }),
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => events.push(event),
    workerActivities: async () => new Map([['chat-1', answers.shift()!]]),
    workersWatcher: {
      applied: (_pane, view, reasons) => views.push([view, [...reasons]]),
      watched: () => {},
      forgotten: () => {},
      cleared: () => {}
    }
  })
  await workers.check('pane', 'turn-ended', 42)
  now = 2_000
  await workers.check('pane', 'poll')
  now = 3_000
  await workers.check('pane', 'poll')
  await workers.check('pane', 'poll')
  await settle()
  expect(views).toEqual([
    [
      {
        activity: 'working',
        open: true,
        helpersRunning: false,
        since: 1_000,
        unverifiableSince: null,
        liveSessions: ['w1'],
        lastTurnId: 42
      },
      ['turn-ended']
    ],
    [
      {
        activity: 'idle',
        open: true,
        helpersRunning: true,
        since: 1_000,
        unverifiableSince: null,
        liveSessions: ['w1'],
        lastTurnId: 42
      },
      ['poll']
    ],
    // An unread answer keeps what was known: an idle pane stays open, not running, with no chat known.
    [
      {
        activity: 'idle',
        open: true,
        helpersRunning: true,
        since: 1_000,
        unverifiableSince: null,
        liveSessions: [],
        lastTurnId: 42
      },
      ['poll']
    ],
    [
      {
        activity: 'none',
        open: false,
        helpersRunning: false,
        since: 1_000,
        unverifiableSince: null,
        liveSessions: [],
        lastTurnId: 42
      },
      ['poll']
    ]
  ])
  expect(workers.viewOf('pane')).toEqual(views.at(-1)?.[0])
  const pane = { conversation: { source: 'slack', externalId: link.externalId }, paneKey: 'pane' }
  expect(events).toEqual([
    { kind: 'workers', ...pane, worktreeId: 'wt', running: true },
    { kind: 'workers', ...pane, worktreeId: 'wt', running: false }
  ])
})
