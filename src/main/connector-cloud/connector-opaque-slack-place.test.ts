import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import type { SlackPlace } from '../../shared/connectors/external-conversation-link'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import { findLink, writeLink } from '../external-conversations/external-conversation-links'
import {
  noteOpaqueSlackPlace,
  readThreadMute
} from '../external-conversations/external-conversation-link-writes'
import { backfillOpaqueSlackPlaces } from '../external-conversations/external-conversation-slack-place-backfill'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { replyTargetOf } from '../external-conversations/external-conversation-types'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connector-leave-thread'
import { dispatchDelivery } from './connector-deliveries'
import { handleThreadMute } from './connector-thread-mute'
import { threadMuteSaves, threadMuteSaving } from './connector-thread-mute-saves'

const THREAD = 'T1:C1:1800000000.000100'
const OPAQUE: ConnectorConversation = { source: 'slack', externalId: 'trigger:sha256deadbeef' }
const PLACE: SlackPlace = { teamId: 'T1', channelId: 'C1', threadTs: '1800000000.000100' }
const MUTED = { outcome: 'accepted', muted: true }
const TURN_ID = 1_800_000_000_300

let sent = 0
const send = (conversation: ConnectorConversation, text: string, extra = {}) => ({
  kind: 'send',
  deliveryId: `d${++sent}`,
  expiresAt: 1_900_000_000_000,
  conversation,
  text,
  asker: {
    userId: 'U1',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    text,
    context: [],
    messageRef: `slack:${THREAD}:1800000000.000${200 + sent}`
  },
  ...extra
})

let orchestration: OrchestrationDb

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-opaque-slack-place-'))
  orchestration = new OrchestrationDb(join(testState.dir, 'orchestration.db'))
  journal.items = []
})

afterEach(async () => {
  orchestration.close()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function seedLink(
  store: ReturnType<typeof createStore>,
  worktreeId: string,
  key: ConnectorConversation,
  id: string,
  extra: Partial<Parameters<typeof writeLink>[2]> = {}
) {
  writeLink(
    store,
    { worktreeId, sshHostId: null },
    {
      ...key,
      sessionId: `session-${id}`,
      agent: 'claude',
      paneKey: `pane-${id}`,
      bot: { kind: 'bot', botId: 'bot1' },
      createdAt: 1,
      ...extra
    }
  )
}

async function botHome() {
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
  await store.flushPendingOrThrowAsync()
  return { store, worktreeId: folderWorkspaceKey(folder.id) }
}

function connector(store: ReturnType<typeof createStore>) {
  const receipts = new DeliveryReceipts(() => orchestration)
  const turns: string[] = []
  const run = (
    key: ConnectorConversation,
    id: string,
    kind: 'connector.start' | 'connector.send',
    text: string
  ) =>
    receipts.run(key, id, kind, [text], async () => {
      turns.push(text)
      return { outcome: 'accepted' }
    })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam implements only delivery/mute members.
  const seam = {
    receipts,
    noteSlackPlace: (key: ConnectorConversation, place: SlackPlace) =>
      noteOpaqueSlackPlace({ store }, key, place),
    start: async (
      _h: unknown,
      key: ConnectorConversation,
      id: string,
      input: { prompt: string }
    ) => ({
      conversation: key,
      initial: await run(key, id, 'connector.start', input.prompt)
    }),
    send: (_h: unknown, key: ConnectorConversation, id: string, msg: { text: string }) =>
      run(key, id, 'connector.send', msg.text)
  } as unknown as ExternalConversationSeam
  const deps = {
    waiting: new Map<string, Promise<unknown>>(),
    read: (key: ConnectorConversation) => readThreadMute(store, key),
    write: threadMuteSaves(store),
    saving: threadMuteSaving,
    mentionsKnown: () => true,
    queued: (_k: ConnectorConversation, work?: () => Promise<unknown>) =>
      Promise.resolve(work?.()).then(() => undefined)
  }
  const machine = {
    runTrigger: async () => false,
    threadMute: (
      delivery: Parameters<typeof handleThreadMute>[1],
      record: Parameters<typeof handleThreadMute>[2],
      carriedBefore?: Promise<boolean>
    ) => handleThreadMute(deps, delivery, record, carriedBefore)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stand-in seam never reads host.
  const host = {} as ExternalConversationHost
  const deliver = async (raw: unknown, later: Parameters<typeof dispatchDelivery>[5] = []) =>
    await dispatchDelivery(seam, host, machine, raw, () => 60_000, later)?.done
  return { deliver, turns }
}

const leave = (store: ReturnType<typeof createStore>, key: ConnectorConversation) => {
  const linked = findLink(store, key)
  const target = linked ? replyTargetOf(linked, TURN_ID) : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leaving reads only these runtime fields.
  const ctx = {
    orchestrationCaller: { sessionId: 'session-bot1' },
    runtime: {
      bots: { enabled: () => true },
      lookAround: { botOfReplyOnly: () => null, botOfLook: () => null },
      requireStore: () => store,
      getConnectorCloud: () => ({ cloudFeatures: () => new Set(['sends.mentioned']) }),
      getExternalConversationSeam: () => ({
        replyTarget: () => target,
        queued: async (_k: unknown, work: (signal: AbortSignal) => Promise<unknown>) => {
          await work(new AbortController().signal)
          return undefined
        }
      })
    }
  } as unknown as Parameters<typeof CONNECTOR_LEAVE_THREAD_METHOD.handler>[1]
  return CONNECTOR_LEAVE_THREAD_METHOD.handler({ sessionId: 'session-bot1' }, ctx)
}

describe('automation-adopted opaque Slack threads', () => {
  it('adopts with slackPlace (mirror off), survives restart, leaves, silences plain replies and automations, and reopens on mention', async () => {
    const { store, worktreeId } = await botHome()
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => orchestration),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {}
    })
    try {
      const chat = {
        worktreeId,
        sessionId: 'session-bot1',
        agent: 'claude' as const,
        bot: { kind: 'bot' as const, botId: 'bot1' },
        slackPlace: PLACE
      }
      expect(seam.adoptRun(OPAQUE, chat, 'Automated triage')).toBe(true)
      expect(seam.slackPlaceOf(OPAQUE)).toEqual(PLACE)
      expect(findLink(store, OPAQUE)?.link.slackPlace).toEqual(PLACE)
      expect(findLink(store, OPAQUE)?.link.mirror).toBeUndefined()
      await store.flushPendingOrThrowAsync()
    } finally {
      seam.dispose('connectors_disabled')
    }

    // Reopen after restart (stopped first turn): link keeps slackPlace; eligible person leaves.
    await closeTestStores()
    const reopened = createStore()
    expect(readThreadMute(reopened, OPAQUE)).toEqual({
      botId: 'bot1',
      muted: false,
      slackPlace: PLACE
    })
    journal.items = [
      {
        itemId: 'u1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          text: 'you can leave this thread',
          origin: 'connector',
          asker: { role: 'member', userId: 'U1', messageRef: `slack:${THREAD}:1800000000.000250` },
          connectorConversation: OPAQUE,
          leaveEligible: true
        }
      },
      {
        itemId: 't1',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        body: { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }
      }
    ]
    await expect(leave(reopened, OPAQUE)).resolves.toEqual({ ok: true })
    expect(readThreadMute(reopened, OPAQUE)).toEqual({
      botId: 'bot1',
      muted: true,
      leaveLine: TURN_ID,
      slackPlace: PLACE
    })

    const after = connector(reopened)
    const automations = [
      {
        automationId: 'auto-1',
        triggerId: 't1',
        botId: 'bot1',
        event: { key: THREAD, actorId: 'U1', occurredAt: 1_800_000_000_000, text: 'fyi' }
      }
    ]
    expect(await after.deliver(send(OPAQUE, 'fyi', { automations }))).toEqual({
      ...MUTED,
      inTurn: true
    })
    expect(after.turns).toEqual([])
    expect(await after.deliver(send(OPAQUE, 'come back', { mentioned: true }))).toEqual({
      outcome: 'accepted'
    })
    expect(await after.deliver(send(OPAQUE, 'follow up'))).toEqual({ outcome: 'accepted' })
    expect(after.turns).toEqual(['come back', 'follow up'])
    expect(readThreadMute(reopened, OPAQUE)).toEqual({
      botId: 'bot1',
      muted: false,
      slackPlace: PLACE
    })
  })

  it('refuses non-bot 3-segment links, DMs, and opaque links without slackPlace', async () => {
    const { store, worktreeId } = await botHome()
    const cases: ConnectorConversation[] = [
      { source: 'slack', externalId: THREAD },
      { source: 'slack', externalId: 'T1:D1:D1:U0BOT' },
      { source: 'slack', externalId: 'trigger:noplace' }
    ]
    for (const [index, key] of cases.entries()) {
      seedLink(store, worktreeId, key, `refuse-${index}`, { sessionId: 'session-bot1' })
      await expect(leave(store, key)).rejects.toMatchObject({ code: 'not_a_thread' })
    }
  })

  it('backfills opaque bot links in one folder write without scanning worktrees, converges on unmatched links, and still self-heals on send', async () => {
    const { store, worktreeId } = await botHome()
    const secondKey: ConnectorConversation = { source: 'slack', externalId: 'trigger:secondopaque' }
    const replayKey: ConnectorConversation = { source: 'slack', externalId: 'trigger:manualonly' }
    ;[OPAQUE, secondKey, replayKey].forEach((key, idx) =>
      seedLink(store, worktreeId, key, `bf-${idx}`)
    )
    const worktreeSpy = vi.spyOn(store, 'getAllWorktreeMeta')
    const folderWriteSpy = vi.spyOn(store, 'updateFolderWorkspace')
    vi.spyOn(store, 'listAutomations').mockReturnValue([
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backfill reads only id and bot.
      { id: 'auto-1', bot: { botId: 'bot1' } } as ReturnType<typeof store.listAutomations>[number]
    ])
    const run = (trigger: string, conversation: ConnectorConversation) => ({
      trigger,
      event: { source: 'slack', subject: THREAD, conversation }
    })
    const runsSpy = vi.spyOn(store, 'listAutomationRunsByAutomation').mockReturnValue(
      new Map([
        [
          'auto-1',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backfill reads only trigger and event.
          [
            run('manual', replayKey),
            run('event', OPAQUE),
            run('event', secondKey)
          ] as unknown as ReturnType<typeof store.listAutomationRuns>
        ]
      ])
    )
    expect(backfillOpaqueSlackPlaces(store)).toBe(2)
    expect(worktreeSpy).not.toHaveBeenCalled()
    expect(folderWriteSpy).toHaveBeenCalledTimes(1)
    expect(findLink(store, OPAQUE)?.link.slackPlace).toEqual(PLACE)
    expect(findLink(store, secondKey)?.link.slackPlace).toEqual(PLACE)
    expect(findLink(store, replayKey)?.link.slackPlace).toBeUndefined()
    expect(findLink(store, replayKey)?.link.slackPlaceChecked).toBe(true)

    runsSpy.mockClear()
    folderWriteSpy.mockClear()
    expect(backfillOpaqueSlackPlaces(store)).toBe(0)
    expect(runsSpy).not.toHaveBeenCalled()
    expect(folderWriteSpy).not.toHaveBeenCalled()

    expect(noteOpaqueSlackPlace({ store }, replayKey, PLACE)).toBe(true)
    expect(findLink(store, replayKey)?.link.slackPlace).toEqual(PLACE)
    expect(findLink(store, replayKey)?.link.slackPlaceChecked).toBeUndefined()
  })

  it('self-heals persisted opaque links from inbound send/start asker.messageRef (write-once) and survives write failure', async () => {
    const { store, worktreeId } = await botHome()
    const startKey: ConnectorConversation = { source: 'slack', externalId: 'trigger:startselfheal' }
    seedLink(store, worktreeId, OPAQUE, 'selfheal', { sessionId: 'session-bot1', muted: true })
    seedLink(store, worktreeId, startKey, 'startheal', { muted: true })
    await store.flushPendingOrThrowAsync()

    const { deliver, turns } = connector(store)
    expect(await deliver(send(OPAQUE, 'still muted'))).toEqual(MUTED)
    expect(turns).toEqual([])
    expect(findLink(store, OPAQUE)?.link.slackPlace).toEqual(PLACE)

    const placeId = Buffer.from(JSON.stringify(['bot', 'bot1'])).toString('base64url')
    const start = (key: ConnectorConversation, prompt: string, extra = {}) => ({
      ...send(key, prompt, extra),
      kind: 'start',
      agent: 'claude',
      placeId,
      prompt
    })
    expect(await deliver(start(startKey, 'ignored', { mentioned: false }))).toEqual(MUTED)
    expect(findLink(store, startKey)?.link.slackPlace).toEqual(PLACE)
    expect(
      await deliver(
        start(OPAQUE, 'wake up', {
          mentioned: true,
          asker: {
            ...send(OPAQUE, 'wake up').asker,
            messageRef: 'slack:T9:C9:1999999999.000999:1999999999.000998'
          }
        })
      )
    ).toEqual({ outcome: 'accepted' })
    expect(turns).toEqual(['wake up'])
    expect(findLink(store, OPAQUE)?.link.slackPlace).toEqual(PLACE)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failingKey: ConnectorConversation = { source: 'slack', externalId: 'trigger:unwritable' }
    seedLink(store, worktreeId, failingKey, 'fail', { muted: true })
    const mutedRetry = send(failingKey, 'muted retry')
    vi.spyOn(store, 'updateFolderWorkspace').mockImplementationOnce(() => {
      throw new Error('disk_readonly')
    })
    // First muted send fails to save coordinates but still records mute receipt; retry recovers them.
    expect(await deliver(mutedRetry)).toEqual(MUTED)
    expect(findLink(store, failingKey)?.link.slackPlace).toBeUndefined()
    expect(await deliver(mutedRetry)).toEqual(MUTED)
    expect(findLink(store, failingKey)?.link.slackPlace).toEqual(PLACE)

    // Carried later send recovers coordinates when the batch head omits messageRef.
    const batchKey: ConnectorConversation = { source: 'slack', externalId: 'trigger:batchlater' }
    seedLink(store, worktreeId, batchKey, 'batch')
    const headNoRef = send(batchKey, 'head', {
      asker: { ...send(batchKey, 'head').asker, messageRef: undefined }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test send matches SendDelivery shape.
    const laterWithRef = send(batchKey, 'later') as unknown as NonNullable<
      Parameters<typeof dispatchDelivery>[5]
    >[number]
    expect(await deliver(headNoRef, [laterWithRef])).toEqual({ outcome: 'accepted' })
    expect(findLink(store, batchKey)?.link.slackPlace).toEqual(PLACE)

    // Silent no-op store write must not report success or fire onLinked.
    const noopKey: ConnectorConversation = { source: 'slack', externalId: 'trigger:noopwrite' }
    seedLink(store, worktreeId, noopKey, 'noop')
    const onLinked = vi.fn()
    vi.spyOn(store, 'updateFolderWorkspace').mockImplementationOnce(() => null)
    expect(noteOpaqueSlackPlace({ store, onLinked }, noopKey, PLACE)).toBe(false)
    expect(onLinked).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})
