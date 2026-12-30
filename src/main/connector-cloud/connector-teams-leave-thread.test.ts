import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { leaveEligibleBatch } from '../external-conversations/external-conversation-leave-eligibility'
import { leaveLines } from '../external-conversations/external-conversation-leave-lines'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import { findLink, writeLink } from '../external-conversations/external-conversation-links'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import { SlackMirror } from '../external-conversations/slack-mirror'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connectors/connector-leave-thread'
import { handleThreadMute } from './connector-thread-mute'
import { threadMuteSaves } from './connector-thread-mute-saves'

const journal = vi.hoisted((): { items: unknown[]; submissions: unknown[] } => ({
  items: [],
  submissions: []
}))
vi.mock('../bots/chats/bot-session-tabs', () => ({
  botOfSession: () => ({ id: 'bot1', name: 'Kestrel' })
}))
vi.mock('../bots/chats/bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: journal })
    })
  })
}))

// As the cloud sends it: a fingerprint, the same for a channel's thread and a direct message.
const KEY: ConversationKey = {
  source: 'teams',
  externalId: 'pQ3kX0mZr8uB1cVwYt5nLs7aDf2gHj4KqWe6RxTyUiO'
}
const TURN = 5000
const RUN = {
  runId: 'r1',
  automation: {
    id: 'a1',
    name: 'Quiet hours',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 0,
    dtstart: 0,
    rrule: '',
    workspaceId: null
  },
  trigger: 'scheduled',
  instructionsLength: 0
}
const askedIn = (kind: ConnectorAsker['place']['kind']): ConnectorAsker => ({
  userId: '33333333-3333-4333-8333-333333333333',
  role: 'member',
  place: { kind, id: '19:orchard@thread.tacv2' },
  text: 'please stop following',
  context: []
})

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-leave-teams-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

/** A Teams chat whose first message was `asker`'s, while a turn asked for `via` one of the ways runs. */
async function chat(
  asker: ConnectorAsker | null,
  features = ['teams'],
  via: 'teams' | 'orca' | 'automation' = 'teams'
) {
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
  const workspace = { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null }
  const bot = { kind: 'bot' as const, botId: 'bot1' }
  writeLink(store, workspace, {
    ...KEY,
    sessionId: 'sess-1',
    agent: 'claude',
    paneKey: 'pane-1',
    bot,
    createdAt: 1
  })
  if (asker) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recording who began a chat reads only these.
    const mirror = new SlackMirror({
      store,
      cloud: () => null,
      botSetting: () => undefined,
      signal: new AbortController().signal
    } as unknown as ConstructorParameters<typeof SlackMirror>[0])
    mirror.opened(findLink(store, KEY), asker, true)
  }
  await store.flushPendingOrThrowAsync()
  const said = { kind: 'message', role: 'user', text: 'please stop following' }
  const messages = {
    teams: {
      ...said,
      origin: 'connector',
      asker,
      connectorConversation: KEY,
      ...leaveEligibleBatch({ ...KEY, bot }, asker ?? undefined)
    },
    orca: said,
    automation: { ...said, origin: 'automation-run', automationRun: RUN }
  }
  journal.submissions =
    via === 'orca'
      ? [
          {
            clientMessageId: 'c1',
            providerItemId: 'u1',
            origin: 'client',
            source: { kind: 'user' }
          }
        ]
      : []
  journal.items = [
    { itemId: 'u1', revision: 1, sequence: 1, observedAt: 1, body: messages[via] },
    {
      itemId: 't1',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }
    }
  ]
  const cloud = { cloudFeatures: () => new Set(features) }
  const leave = () =>
    CONNECTOR_LEAVE_THREAD_METHOD.handler(
      { sessionId: 'sess-1' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leaving reads only these runtime fields.
      {
        runtime: {
          parts: {
            bots: {
              lookAround: { botOfReplyOnly: () => null, botOfLook: () => null },
              getConnectorCloud: () => cloud,
              getExternalConversationSeam: () => ({
                replyTarget: () => ({ key: KEY, turnId: TURN }),
                queued: async (_key: unknown, work: (signal: AbortSignal) => Promise<unknown>) => {
                  await work(new AbortController().signal)
                  return undefined
                }
              }),
              records: { enabled: () => true }
            },
            host: {
              requireStore: () => store
            }
          }
        },
        orchestrationCaller: { sessionId: 'sess-1' }
      } as unknown as Parameters<typeof CONNECTOR_LEAVE_THREAD_METHOD.handler>[1]
    )
  return { store, leave, cloud }
}

/** What the mute makes of a message there; null when it goes on to the assistant. */
const hears = (store: ReturnType<typeof createStore>, asker: ConnectorAsker, mentioned: boolean) =>
  handleThreadMute(
    {
      read: (key) => readThreadMute(store, key),
      write: threadMuteSaves(store),
      queued: async (_key, work) => {
        await work?.()
        return undefined
      },
      waiting: new Map(),
      mentionsKnown: () => true
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mute reads only these delivery fields.
    {
      kind: 'send',
      deliveryId: 'd1',
      conversation: KEY,
      text: 'and now?',
      asker,
      ...(mentioned ? { mentioned: true } : {})
    } as unknown as Parameters<typeof handleThreadMute>[1],
    async (handled) => await handled()
  )

it.each(['channel', 'public_channel', 'private_channel'] as const)(
  'leaves a thread in a %s, confirms it, and comes back on a mention',
  async (kind) => {
    const { store, leave, cloud } = await chat(askedIn(kind))
    await expect(leave()).resolves.toEqual({ ok: true })
    expect(readThreadMute(store, KEY)).toMatchObject({ muted: true, leaveLine: TURN })

    const posted: unknown[] = []
    leaveLines({
      store,
      cloud: () => ({
        ...cloud,
        reply: async (body) => {
          posted.push(body)
          return { ok: true }
        }
      })
    }).post({ ...KEY, sessionId: 'sess-1' }, TURN)
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ conversation: KEY, turnId: TURN })

    const deliver = async (mentioned: boolean) =>
      await hears(store, askedIn(kind), mentioned)?.decided
    await expect(deliver(false)).resolves.toEqual({ outcome: 'accepted' })
    await expect(deliver(true)).resolves.toBe('send')
    expect(readThreadMute(store, KEY)).toMatchObject({ muted: false })
  }
)

const WAYS = ['teams', 'orca', 'automation'] as const

it.each(WAYS)('leaves a channel’s thread when asked by way of %s', async (via) => {
  const { store, leave } = await chat(askedIn('public_channel'), ['teams'], via)
  await expect(leave()).resolves.toEqual({ ok: true })
  expect(readThreadMute(store, KEY)).toMatchObject({ muted: true })
})

it.each(
  WAYS.flatMap((via) => [
    [via, 'direct_message'] as const,
    [via, 'group_message'] as const,
    [via, null] as const
  ])
)('by way of %s, never leaves where there is no channel: %s', async (via, kind) => {
  const { store, leave } = await chat(kind && askedIn(kind), ['teams'], via)
  await expect(leave()).rejects.toMatchObject({ code: 'not_a_thread' })
  // Nothing is saved, so no "Left this thread" is owed.
  expect(readThreadMute(store, KEY)).toEqual({ botId: 'bot1', muted: false })
})

it.each(['direct_message', 'group_message'] as const)(
  'passes every message of a %s on, whatever is saved',
  async (kind) => {
    const { store } = await chat(askedIn(kind))
    await threadMuteSaves(store)(KEY, true)
    expect(readThreadMute(store, KEY)).toMatchObject({ muted: true })
    expect(hears(store, askedIn(kind), false)).toBeNull()
  }
)

it('stays when the cloud does not offer Teams', async () => {
  const { store, leave } = await chat(askedIn('channel'), [
    'discord.leaveThread',
    'sends.mentioned'
  ])
  await expect(leave()).rejects.toMatchObject({ code: 'leave_unavailable' })
  expect(readThreadMute(store, KEY)).toMatchObject({ muted: false })
})
