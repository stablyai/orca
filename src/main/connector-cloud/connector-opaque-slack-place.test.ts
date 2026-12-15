import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const journal = vi.hoisted(() => ({ items: [] as unknown[] }))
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
  backfillOpaqueSlackPlaces,
  readThreadMute,
  writeLinkFact
} from '../external-conversations/external-conversation-link-writes'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam implements only delivery/mute members.
  const seam = {
    receipts,
    noteSlackPlace: (key: ConnectorConversation, place: SlackPlace) =>
      writeLinkFact(store, key, { slackPlace: place }),
    send: (_host: unknown, key: ConnectorConversation, id: string, message: { text: string }) =>
      receipts.run(key, id, 'connector.send', [message.text], async () => {
        turns.push(message.text)
        return { outcome: 'accepted' }
      })
  } as unknown as ExternalConversationSeam
  const deps = {
    waiting: new Map<string, Promise<unknown>>(),
    read: (key: ConnectorConversation) => readThreadMute(store, key),
    write: threadMuteSaves(store),
    saving: threadMuteSaving,
    mentionsKnown: () => true,
    queued: (_key: ConnectorConversation, work?: () => Promise<unknown>) =>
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
  const deliver = async (raw: unknown) =>
    await dispatchDelivery(seam, host, machine, raw, () => 60_000)?.done
  return { deliver, turns }
}

function leaveContextFor(
  store: ReturnType<typeof createStore>,
  key: ConnectorConversation,
  sessionId = 'session-bot1'
) {
  const linked = findLink(store, key)
  const target = linked ? replyTargetOf(linked, TURN_ID) : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leaving reads only these runtime fields.
  return {
    orchestrationCaller: { sessionId },
    runtime: {
      bots: { enabled: () => true },
      lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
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
      expect(
        seam.adoptRun(
          OPAQUE,
          {
            worktreeId,
            sessionId: 'session-bot1',
            agent: 'claude',
            bot: { kind: 'bot', botId: 'bot1' },
            slackPlace: PLACE
          },
          'Automated triage'
        )
      ).toBe(true)
      expect(seam.slackPlaceOf(OPAQUE)).toEqual(PLACE)
      const adopted = findLink(store, OPAQUE)!.link
      expect(adopted.slackPlace).toEqual(PLACE)
      expect(adopted.mirror).toBeUndefined()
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
    await expect(
      CONNECTOR_LEAVE_THREAD_METHOD.handler(
        { sessionId: 'session-bot1' },
        leaveContextFor(reopened, OPAQUE)
      )
    ).resolves.toEqual({ ok: true })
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
    const workspace = { worktreeId, sshHostId: null }
    const cases: ConnectorConversation[] = [
      { source: 'slack', externalId: THREAD },
      { source: 'slack', externalId: 'T1:D1:D1:U0BOT' },
      { source: 'slack', externalId: 'trigger:noplace' }
    ]
    for (const [index, key] of cases.entries()) {
      writeLink(store, workspace, {
        ...key,
        sessionId: 'session-bot1',
        agent: 'claude',
        paneKey: `pane-refuse-${index}`,
        bot: { kind: 'bot', botId: 'bot1' },
        createdAt: 1
      })
      await expect(
        CONNECTOR_LEAVE_THREAD_METHOD.handler(
          { sessionId: 'session-bot1' },
          leaveContextFor(store, key)
        )
      ).rejects.toMatchObject({ code: 'not_a_thread' })
    }
  })

  it('backfills persisted opaque links once from AutomationRun history and skips manual replays', async () => {
    const { store, worktreeId } = await botHome()
    const workspace = { worktreeId, sshHostId: null }
    const replayKey: ConnectorConversation = { source: 'slack', externalId: 'trigger:manualonly' }
    writeLink(store, workspace, {
      ...OPAQUE,
      sessionId: 'session-opaque',
      agent: 'claude',
      paneKey: 'pane-opaque',
      bot: { kind: 'bot', botId: 'bot1' },
      createdAt: 1
    })
    writeLink(store, workspace, {
      ...replayKey,
      sessionId: 'session-manual',
      agent: 'claude',
      paneKey: 'pane-manual',
      bot: { kind: 'bot', botId: 'bot1' },
      createdAt: 1
    })
    vi.spyOn(store, 'listAutomationRuns').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backfill reads only trigger and event.
      [
        { trigger: 'manual', event: { source: 'slack', subject: THREAD, conversation: replayKey } },
        { trigger: 'event', event: { source: 'slack', subject: THREAD, conversation: OPAQUE } }
      ] as unknown as ReturnType<typeof store.listAutomationRuns>
    )
    expect(backfillOpaqueSlackPlaces(store)).toBe(1)
    expect(findLink(store, OPAQUE)?.link.slackPlace).toEqual(PLACE)
    expect(findLink(store, replayKey)?.link.slackPlace).toBeUndefined()
    expect(backfillOpaqueSlackPlaces(store)).toBe(0)
  })

  it('self-heals persisted opaque links from inbound send asker.messageRef before handleThreadMute (write-once)', async () => {
    const { store, worktreeId } = await botHome()
    const workspace = { worktreeId, sshHostId: null }
    writeLink(store, workspace, {
      ...OPAQUE,
      sessionId: 'session-bot1',
      agent: 'claude',
      paneKey: 'pane-selfheal',
      bot: { kind: 'bot', botId: 'bot1' },
      muted: true,
      createdAt: 1
    })
    await store.flushPendingOrThrowAsync()

    const { deliver, turns } = connector(store)
    expect(findLink(store, OPAQUE)?.link.slackPlace).toBeUndefined()
    expect(await deliver(send(OPAQUE, 'still muted'))).toEqual(MUTED)
    expect(turns).toEqual([])
    expect(findLink(store, OPAQUE)?.link.slackPlace).toEqual(PLACE)

    // Write-once: a later delivery with a different ref never overwrites slackPlace, and a mention unmutes.
    expect(
      await deliver(
        send(OPAQUE, 'wake up', {
          mentioned: true,
          asker: {
            userId: 'U1',
            role: 'member',
            place: { kind: 'public_channel', id: 'C9' },
            text: 'wake up',
            context: [],
            messageRef: 'slack:T9:C9:1999999999.000999:1999999999.000998'
          }
        })
      )
    ).toEqual({ outcome: 'accepted' })
    expect(turns).toEqual(['wake up'])
    expect(findLink(store, OPAQUE)?.link.slackPlace).toEqual(PLACE)
  })
})
