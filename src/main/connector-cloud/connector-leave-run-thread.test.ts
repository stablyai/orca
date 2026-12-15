import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const journal = vi.hoisted((): { items: unknown[] } => ({ items: [] }))
vi.mock('../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === 'session-bot1' ? { id: 'bot1', name: 'Reviewer' } : null
}))
vi.mock('../bots/bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: { items: journal.items, submissions: [] } })
    })
  })
}))
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { leaveLines } from '../external-conversations/external-conversation-leave-lines'
import {
  linkedSlackThread,
  readThreadMute,
  writeLinkFact
} from '../external-conversations/external-conversation-link-writes'
import { writeLink } from '../external-conversations/external-conversation-links'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connector-leave-thread'
import { botMessageBody } from '../bots/bot-run-message-body'
import { automationRunMemoryLabel } from '../bots/bot-turn-source'
import { handleThreadMute, type RecordHandled } from './connector-thread-mute'
import { threadMuteSaves, threadMuteSaving } from './connector-thread-mute-saves'

// An automation run's cloud conversation: its id is a hash that names no Slack thread.
const THREAD = 'T1:C1:1800000000.000100'
const RUN: ConnectorConversation = { source: 'slack', externalId: 'trigger:run-hash' }
const TURN_ID = 1_800_000_000_300

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-leave-run-thread-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

/** bot1's chat linked to the run's conversation, as a run adopts it (`keepsThread`: by this Orca). */
async function runChat(keepsThread: boolean) {
  const store = createStore()
  const group = store.createProjectGroup({
    name: 'Bots',
    parentPath: testState.dir,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({
    projectGroupId: group.id,
    folderPath: testState.dir
  })
  writeLink(
    store,
    { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null },
    {
      ...RUN,
      sessionId: 'session-bot1',
      agent: 'claude',
      paneKey: 'pane-run',
      bot: { kind: 'bot', botId: 'bot1' },
      createdAt: 1
    }
  )
  if (keepsThread) {
    writeLinkFact(store, RUN, { slackThread: THREAD })
  }
  await store.flushPendingOrThrowAsync()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leaving reads only these runtime fields.
  const context = {
    runtime: {
      bots: { enabled: () => true },
      lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
      requireStore: () => store,
      getConnectorCloud: () => ({ cloudFeatures: () => new Set(['sends.mentioned']) }),
      getExternalConversationSeam: () => ({
        replyTarget: () => ({ key: RUN, turnId: TURN_ID }),
        queued: async (_key: unknown, work: (signal: AbortSignal) => Promise<unknown>) => {
          await work(new AbortController().signal)
          return undefined
        }
      })
    },
    orchestrationCaller: { sessionId: 'session-bot1' }
  } as unknown as Parameters<typeof CONNECTOR_LEAVE_THREAD_METHOD.handler>[1]
  const leave = () => CONNECTOR_LEAVE_THREAD_METHOD.handler({ sessionId: 'session-bot1' }, context)
  const mute = {
    waiting: new Map<string, Promise<unknown>>(),
    read: (key: ConnectorConversation) => readThreadMute(store, key),
    thread: (key: ConnectorConversation) => linkedSlackThread(store, key),
    write: threadMuteSaves(store),
    saving: threadMuteSaving,
    queued: (_key: ConnectorConversation, work?: () => Promise<unknown>) =>
      Promise.resolve(work?.()).then(() => undefined)
  }
  const record: RecordHandled = async (handled) => ({ ...(await handled()), muted: true })
  const reply = (text: string, mentioned = false) =>
    handleThreadMute(
      mute,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with only the fields the mute reads.
      { kind: 'send', conversation: RUN, text, mentioned, asker: { role: 'member' } } as Parameters<
        typeof handleThreadMute
      >[1],
      record
    )?.decided ?? null
  return { store, leave, reply }
}

function runningTurn(body: object) {
  journal.items = [
    { itemId: 'u1', revision: 1, sequence: 1, observedAt: 1, body },
    {
      itemId: 't1',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }
    }
  ]
}

it('leaves the thread an automation run answers, from its own turn or a person’s later', async () => {
  const { store, leave, reply } = await runChat(true)
  // The run's prompt as the launcher sends it.
  runningTurn(
    botMessageBody('Answer in the thread, then leave it.', {
      memorySource: automationRunMemoryLabel('Route reports', { source: 'slack', place: '#bugs' }),
      automationRun: {
        runId: 'r1',
        automation: {
          id: 'a1',
          name: 'Route reports',
          enabled: true,
          nextRunAt: 0,
          updatedAt: 0,
          dtstart: 0,
          rrule: '',
          workspaceId: null
        },
        trigger: 'event',
        instructionsLength: 36
      }
    })
  )
  expect(await leave()).toEqual({ ok: true })
  // The confirmation the cloud records the leave by goes to the run's own conversation.
  const posted: unknown[] = []
  const cloud = {
    cloudFeatures: () => new Set(['sends.mentioned']),
    reply: async (body: unknown) => (posted.push(body), { ok: true as const })
  }
  leaveLines({ store, cloud: () => cloud }).resume(() => null)
  await expect
    .poll(() => posted)
    .toEqual([expect.objectContaining({ conversation: RUN, turnId: TURN_ID })])

  expect(await reply('thanks')).toMatchObject({ muted: true })
  expect(await reply('one more', true)).toBe('send')
  expect(readThreadMute(store, RUN)).toEqual({ botId: 'bot1', muted: false })

  runningTurn({
    kind: 'message',
    role: 'user',
    text: 'you can leave now',
    origin: 'connector',
    asker: { role: 'member', userId: 'U1', messageRef: `slack:${THREAD}:1800000000.000250` },
    connectorConversation: RUN,
    leaveEligible: true
  })
  expect(await leave()).toEqual({ ok: true })
})

it('reads a run’s link saved before its thread was kept as no thread', async () => {
  const { leave, reply } = await runChat(false)
  runningTurn({ kind: 'message', role: 'user', text: 'leave', origin: 'automation-run' })
  await expect(leave()).rejects.toMatchObject({ code: 'not_a_thread' })
  expect(reply('thanks')).toBeNull()
})
