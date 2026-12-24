import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_RUNTIME_CAPABILITIES,
  BOTS_ITEM_OWNER_ADD_CAPABILITY,
  BOTS_ITEM_OWNER_EDIT_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { RPC_PARAMS_BY_METHOD } from '../../shared/rpc-contract/rpc-params-catalog.generated'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { BOT_ITEMS_METHODS } from '../runtime/rpc/methods/bots-items'
import { MOBILE_BOT_RPC_METHODS } from '../runtime/rpc/server/runtime-rpc-mobile-bot-methods'
import type { RpcContext } from '../runtime/rpc/core'
import { BotItemError } from './bot-item-error'
import { botItemChangeMail } from './bot-items-mail-text'
import { BotItemsStore } from './bot-items-store'

const BOT_ACTIVE = {
  id: 'bot-active',
  name: 'Builder Bot',
  folderWorkspaceId: 'ws-active',
  agent: 'codex' as const,
  paused: false,
  chatSessionId: '11111111-1111-4111-8111-111111111111',
  chatAgent: 'codex' as const
}

const BOT_PAUSED = {
  id: 'bot-paused',
  name: 'Sleepy Bot',
  folderWorkspaceId: 'ws-paused',
  agent: 'codex' as const,
  paused: true,
  chatSessionId: '22222222-2222-4222-8222-222222222222',
  chatAgent: 'codex' as const
}

const OWNER = { kind: 'owner' } as const

describe('bot items owner add & edit', () => {
  const dirs: string[] = []
  const closers: (() => void)[] = []

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    closers.splice(0).forEach((close) => close())
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  function openStore(): BotItemsStore {
    const dir = mkdtempSync(join(tmpdir(), 'orca-owner-items-'))
    dirs.push(dir)
    const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
    closers.push(() => store.dispose())
    return store
  }

  it('store.ownerAdd with mail=true creates working item, queues owed mail, and formats owner-made mail', () => {
    const store = openStore()
    const outcome = store.ownerAdd(
      {
        ownerBotId: BOT_ACTIVE.id,
        chatId: BOT_ACTIVE.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Ship multi-host bot tasks',
        description: 'Support creating tasks on any paired machine.',
        doneMeans: 'Tests pass and RPCs are allowlisted.',
        status: 'working',
        mail: true,
        requestId: 'req-create-1'
      },
      OWNER
    )

    expect(outcome.created).toBe(true)
    expect(outcome.woke).toBe(true)
    expect(outcome.eventId).not.toBeNull()

    const item = store.get(outcome.uid)!
    expect(item.number).toBe(1)
    expect(item.status).toBe('working')
    expect(item.title).toBe('Ship multi-host bot tasks')
    expect(item.description).toBe('Support creating tasks on any paired machine.')
    expect(item.doneMeans).toBe('Tests pass and RPCs are allowlisted.')

    const { mails } = store.owedMail(0)
    expect(mails).toHaveLength(1)
    const formatted = botItemChangeMail(mails[0]!.changes)
    expect(formatted).not.toBeNull()
    expect(formatted!.subject).toContain('Your owner created it and asked you to start now')
    expect(formatted!.body).toContain(
      'Your owner created item #1 "Ship multi-host bot tasks" for you and asked you to start now.'
    )
    expect(formatted!.body).toContain('Support creating tasks on any paired machine.')
    expect(formatted!.body).toContain('Done means: Tests pass and RPCs are allowlisted.')
  })

  it('store.ownerAdd with mail=false saves Planned with no owed mail and dedupes requestId', () => {
    const store = openStore()
    const first = store.ownerAdd(
      {
        ownerBotId: BOT_ACTIVE.id,
        chatId: BOT_ACTIVE.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Backlog cleanup',
        status: 'planned',
        mail: false,
        requestId: 'req-dup-1'
      },
      OWNER
    )
    expect(first.created).toBe(true)
    expect(first.woke).toBe(false)
    expect(store.owedMail(0).mails).toHaveLength(0)

    const duplicate = store.ownerAdd(
      {
        ownerBotId: BOT_ACTIVE.id,
        chatId: BOT_ACTIVE.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Backlog cleanup',
        status: 'planned',
        mail: true,
        requestId: 'req-dup-1'
      },
      OWNER
    )
    expect(duplicate).toEqual({
      uid: first.uid,
      eventId: first.eventId,
      created: false,
      woke: false
    })
    expect(store.newestNumber()).toBe(1)
  })

  it('store.ownerEdit updates fields, clears empty description/doneMeans, enforces expectedVersion, and mails active items only', () => {
    const store = openStore()
    const active = store.ownerAdd(
      {
        ownerBotId: BOT_ACTIVE.id,
        chatId: BOT_ACTIVE.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Initial title',
        description: 'Initial desc',
        doneMeans: 'Initial done',
        status: 'working',
        mail: false
      },
      OWNER
    )
    const before = store.get(active.uid)!
    const edited = store.ownerEdit(
      active.uid,
      {
        expectedVersion: before.version,
        title: 'Updated title',
        description: '',
        doneMeans: 'Green CI'
      },
      OWNER
    )
    expect(edited.woke).toBe(true)
    expect(edited.eventId).not.toBeNull()

    const after = store.get(active.uid)!
    expect(after.title).toBe('Updated title')
    expect(after.description).toBeNull()
    expect(after.doneMeans).toBe('Green CI')
    expect(after.version).toBe(before.version + 1)
    expect(store.owedMail(0).mails).toHaveLength(1)

    // Stale expectedVersion is refused with item_changed
    expect(() =>
      store.ownerEdit(active.uid, { expectedVersion: before.version, title: 'Stale' }, OWNER)
    ).toThrowError(BotItemError)
    try {
      store.ownerEdit(active.uid, { expectedVersion: before.version, title: 'Stale' }, OWNER)
    } catch (error) {
      expect(error).toHaveProperty('code', 'item_changed')
    }

    // No-op edit returns unchanged with no mail
    const noop = store.ownerEdit(active.uid, { title: 'Updated title' }, OWNER)
    expect(noop).toEqual({ uid: active.uid, eventId: null, unchanged: true, woke: false })

    // Editing a planned item stays quiet (woke: false)
    const planned = store.ownerAdd(
      {
        ownerBotId: BOT_ACTIVE.id,
        chatId: BOT_ACTIVE.chatSessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Planned task',
        status: 'planned',
        mail: false
      },
      OWNER
    )
    const plannedEdit = store.ownerEdit(planned.uid, { title: 'Planned task v2' }, OWNER)
    expect(plannedEdit.woke).toBe(false)
  })

  it('RPC handlers bots.items.owner.add and bots.items.owner.edit wire store, changed notifications, and paused-bot wake policy', async () => {
    const store = openStore()
    const addMethod = BOT_ITEMS_METHODS.find((m) => m.name === 'bots.items.owner.add')!
    const editMethod = BOT_ITEMS_METHODS.find((m) => m.name === 'bots.items.owner.edit')!
    expect(addMethod).toBeDefined()
    expect(editMethod).toBeDefined()

    const homeActive = agentSessionRecordFixture({
      sessionId: BOT_ACTIVE.chatSessionId,
      provider: 'codex',
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(BOT_ACTIVE.folderWorkspaceId) }
    })
    const homePaused = agentSessionRecordFixture({
      sessionId: BOT_PAUSED.chatSessionId,
      provider: 'codex',
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(BOT_PAUSED.folderWorkspaceId) }
    })
    const records = new Map([
      [
        BOT_ACTIVE.chatSessionId,
        { record: homeActive, view: agentSessionConversationView(homeActive) }
      ],
      [
        BOT_PAUSED.chatSessionId,
        { record: homePaused, view: agentSessionConversationView(homePaused) }
      ]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host surface for botHomeMailSession.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: (id: string) => records.get(id)?.record ?? null,
          getConversation: (id: string) => records.get(id)?.view ?? null,
          listConversations: () => [...records.values()].map((entry) => entry.view),
          isSessionTabVisible: () => true
        }
      }
    } as unknown as StructuredAgentSessionHost)

    const changed = vi.fn()
    const sendOwedMail = vi.fn(async () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This stub supplies the runtime methods the owner-add and owner-edit RPC handlers invoke.
    const context = {
      runtime: {
        ensureStructuredAgentSessionHost: async () => {},
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
        bots: {
          assertEnabled: () => {},
          list: () => [BOT_ACTIVE, BOT_PAUSED]
        },
        botItems: {
          store: () => store,
          chatRootOf: (id: string) => id,
          chatTitleOf: () => 'Home Chat',
          chatSource: () => ({ kind: 'home', title: 'Home Chat' }),
          changed,
          sendOwedMail,
          views: async (records: ReturnType<BotItemsStore['get']>[]) =>
            records.map((r) => ({
              uid: r!.uid,
              number: r!.number,
              title: r!.title,
              description: r!.description,
              doneMeans: r!.doneMeans,
              status: r!.status,
              version: r!.version,
              links: [],
              owner: { botId: r!.ownerBotId, name: 'Builder Bot' },
              chat: { id: r!.chatId, kind: 'home', title: 'Home Chat', gone: false },
              createdAt: r!.createdAt,
              updatedAt: r!.updatedAt,
              lastActivityAt: r!.lastActivityAt,
              lastEventId: `e${r!.lastEventId}`,
              othersLastEventId: `e${r!.lastEventId}`
            }))
        },
        getOrchestrationDb: () => null,
        getExistingOrchestrationDb: () => null
      }
    } as unknown as RpcContext

    // Active bot with startImmediately (default true) wakes bot
    const ownerWriteReply = z.object({
      item: z.object({ uid: z.string(), status: z.string(), title: z.string() }),
      woke: z.boolean()
    })
    const activeRes = ownerWriteReply.parse(
      await addMethod.handler({ botId: BOT_ACTIVE.id, title: 'Wake active bot' }, context)
    )
    expect(activeRes.woke).toBe(true)
    expect(activeRes.item.status).toBe('working')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(sendOwedMail).toHaveBeenCalledTimes(1)

    // Paused bot does NOT wake even when startImmediately=true
    const pausedRes = ownerWriteReply.parse(
      await addMethod.handler(
        { botId: BOT_PAUSED.id, title: 'Queue for paused bot', startImmediately: true },
        context
      )
    )
    expect(pausedRes.woke).toBe(false)
    expect(sendOwedMail).toHaveBeenCalledTimes(1)

    // Edit active item wakes bot and notifies changed
    const editRes = ownerWriteReply.parse(
      await editMethod.handler(
        { botId: BOT_ACTIVE.id, item: activeRes.item.uid, title: 'Wake active bot v2' },
        context
      )
    )
    expect(editRes.item.title).toBe('Wake active bot v2')
    expect(editRes.woke).toBe(true)
    expect(sendOwedMail).toHaveBeenCalledTimes(2)
  })

  it('advertises capabilities, allowlists mobile RPC methods, and registers params catalog entries', () => {
    expect(BOT_RUNTIME_CAPABILITIES).toContain(BOTS_ITEM_OWNER_ADD_CAPABILITY)
    expect(BOT_RUNTIME_CAPABILITIES).toContain(BOTS_ITEM_OWNER_EDIT_CAPABILITY)

    expect(MOBILE_BOT_RPC_METHODS).toContain('bots.items.owner.add')
    expect(MOBILE_BOT_RPC_METHODS).toContain('bots.items.owner.edit')
    expect(MOBILE_BOT_RPC_METHODS).toContain('bots.items.owner.reassign')

    expect(RPC_PARAMS_BY_METHOD).toHaveProperty('bots.items.owner.add')
    expect(RPC_PARAMS_BY_METHOD).toHaveProperty('bots.items.owner.edit')
  })
})
