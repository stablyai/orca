import { afterEach, describe, expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { memoryBotItemsRemote } from '../../orchestration/messaging/bot-recipient.test-fixture'
import { BOT_ITEM_ORIGIN_PREFIX, checkedWorkerOrigin } from './worker-origin'

const OWNER_CHAT = testOrcaSessionId('75233a10-1f7e-4c55-9d43-1b1a8c3c1301')
const OTHER_CHAT = testOrcaSessionId('75233a10-1f7e-4c55-9d43-1b1a8c3c1302')
const OWNER_BOT = makeTestBot({
  id: 'owner-bot',
  name: 'Owner Bot',
  folderWorkspaceId: 'owner-home',
  chatSessionId: OWNER_CHAT
})
const OTHER_BOT = makeTestBot({
  id: 'other-bot',
  name: 'Other Bot',
  folderWorkspaceId: 'other-home',
  chatSessionId: OTHER_CHAT
})
const OWNER_ACTOR = { kind: 'bot', botId: OWNER_BOT.id, chatId: OWNER_CHAT } as const

describe('checkedWorkerOrigin', () => {
  const stores: BotItemsStore[] = []
  const dbs: OrchestrationDb[] = []

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    for (const store of stores.splice(0)) {
      store.dispose()
    }
    for (const db of dbs.splice(0)) {
      db.close()
    }
  })

  function setup() {
    const store = BotItemsStore.open(':memory:')
    const orchDb = new OrchestrationDb(':memory:')
    stores.push(store)
    dbs.push(orchDb)
    const chats = new Map(
      [
        [OWNER_CHAT, 'owner-home', 'Home Chat'],
        [OTHER_CHAT, 'other-home', 'Other Chat']
      ].map(([sessionId, folder, conversationName]) => [
        sessionId,
        agentSessionConversationView(
          agentSessionRecordFixture({
            sessionId,
            conversationName,
            location: { workspaceId: folderWorkspaceKey(folder!) }
          })
        )
      ])
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the conversation lookup seam is used.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => chats.get(id) ?? null,
          listConversations: () => [...chats.values()],
          isSessionTabRetired: () => false
        }
      }
    } as unknown as StructuredAgentSessionHost)
    const remote = memoryBotItemsRemote(store)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the ports checkedWorkerOrigin reads are provided over real stores.
    const runtime = {
      parts: {
        commands: { automations: { list: () => [] } },
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          botItems: {
            store: () => remote,
            chatRootOf: (id: string) => id,
            chatSource: () => ({ kind: 'home', title: null }),
            owningChat: () => ({ id: OWNER_CHAT, kind: 'chat', title: 'Home Chat' })
          },
          records: {
            enabled: () => true,
            assertEnabled: () => {},
            list: () => [OWNER_BOT, OTHER_BOT]
          }
        },
        orchestration: {
          getOrchestrationDb: () => orchDb,
          getExistingOrchestrationDb: () => orchDb
        }
      }
    } as unknown as OrcaRuntimeService

    const check = (itemNumber: number, sessionId = OWNER_CHAT) =>
      checkedWorkerOrigin(`${BOT_ITEM_ORIGIN_PREFIX}${itemNumber}`, {
        runtime,
        orchestrationCaller: {
          address: formatOrcaSessionAddress(sessionId),
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: sessionId,
          sessionId,
          workspaceId: folderWorkspaceKey(sessionId === OTHER_CHAT ? 'other-home' : 'owner-home')
        }
      })

    const addItem = (title: string) =>
      store.add(
        {
          ownerBotId: OWNER_BOT.id,
          chatId: OWNER_CHAT,
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        OWNER_ACTOR
      ).uid

    return { store, check, addItem }
  }

  it('adds an openQuestion hint only when the caller owns a Needs you item with an open ask', async () => {
    const { store, check, addItem } = setup()

    const askedUid = addItem('Draft release notes')
    const askedNumber = store.get(askedUid)!.number
    store.set(
      askedUid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Ship as v2?', options: [{ label: 'Yes' }] }] }
      },
      OWNER_ACTOR
    )
    const askedOrigin = await check(askedNumber)
    expect(askedOrigin.linkedItem).toEqual({
      number: askedNumber,
      title: 'Draft release notes',
      chatTitle: 'Home Chat',
      openQuestion: `Item ${askedNumber} stays Needs you while a question is open; if this work supersedes it, run \`orca bot item set ${askedNumber} --status in-progress\`.`
    })
    store.linkStartedWorker(askedUid, 'ctx_rework', OWNER_ACTOR)
    expect(store.get(askedUid)!.status).toBe('needs_you')

    // Another bot linking to the same item cannot change its status and gets no openQuestion hint.
    const otherOrigin = await check(askedNumber, OTHER_CHAT)
    expect(otherOrigin.linkedItem.openQuestion).toBeUndefined()
    expect(otherOrigin.linkedItem.otherBotOwner).toEqual({
      botId: OWNER_BOT.id,
      name: OWNER_BOT.name
    })

    // Once the owner answers, the item moves on and future starts get no hint.
    store.ownerComment(askedUid, 'Yes', { kind: 'owner' })
    expect((await check(askedNumber)).linkedItem.openQuestion).toBeUndefined()

    // A Needs you item with only a comment (no --ask) moves to In progress on worker start, so no hint.
    const plainUid = addItem('Review draft')
    const plainNumber = store.get(plainUid)!.number
    store.set(plainUid, { status: 'needs_you', comment: 'Take a look.' }, OWNER_ACTOR)
    expect((await check(plainNumber)).linkedItem.openQuestion).toBeUndefined()
    store.linkStartedWorker(plainUid, 'ctx_plain', OWNER_ACTOR)
    expect(store.get(plainUid)!.status).toBe('working')
  })
})
