import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  chatPaneKey,
  type ConversationChat
} from '../../external-conversations/external-conversation-chat'
import { DeliveryReceipts } from '../../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-link-index'
import { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import { runtimeBotConversations } from './bot-conversations'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_CHATS_CLOSE_METHOD } from '../../runtime/rpc/methods/bots/chats/chats-close'
import { BotItemWriteRevisions } from '../items/bot-item-write-revisions'
import { BotItemsStore } from '../items/bot-items-store'
import type { TabPerson } from '../team-share/teammate-rules'
import {
  addOpenItem,
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  BOT_ACTOR,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeAuto,
  makeBot,
  TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'

const OTHER_HOME = testChatId(50)
const MATE_CHAT = testChatId(51)
const SLACK_KEY: ConversationKey = {
  source: 'slack',
  externalId: 'T_CLOSE:C_CLOSE:1700000001.000100:U_BOT'
}
const SLACK_LINK: ExternalConversationLink = {
  ...SLACK_KEY,
  sessionId: TASK_CHAT,
  paneKey: chatPaneKey(TASK_CHAT),
  agent: 'codex',
  bot: { kind: 'bot', botId: 'bot-2100' },
  title: 'Release audit',
  createdAt: 1_700_000_000_000
}
const MATE_SHARE = {
  kind: 'account' as const,
  shareId: 'share-mate',
  accountId: 'acct-mate',
  name: 'Mate',
  email: 'mate@example.com',
  addedAt: 1,
  acceptedAt: 2
}
const MATE: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-mate',
  name: 'Mate',
  workspaceId: null,
  role: 'member'
}

describe('orca bot chats close', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let itemsStore: BotItemsStore | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    itemsStore?.dispose()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = itemsStore = tmpDir = undefined
  })

  async function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-close-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(),
      restartable: true,
      recoveryCapsule: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    )
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    const other: Bot = {
      ...makeBot(OTHER_HOME),
      id: 'bot-other',
      name: 'Other Bot',
      folderWorkspaceId: 'fw-other'
    }
    const bots = [makeBot(HOME), other]
    for (const [id, location] of [
      [HOME, botLoc()],
      [OTHER_HOME, botLoc(folderWorkspaceKey('fw-other'))]
    ] as const) {
      expect(await attachChat(r.host, id, `thread-${id}`, location)).toMatchObject({ ok: true })
      await r.host.tabs.setSessionTabVisibility(id, true)
    }
    const automations: Automation[] = []
    const linked = new Set<string>()
    let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
      id: HOME_FOLDER_ID,
      externalConversations: []
    }
    const linkStore: ExternalConversationLinkStore & { getSettings: () => Record<string, never> } =
      {
        getSettings: () => ({}),
        getWorktreeMeta: () => undefined,
        setWorktreeMeta: () => {},
        getRepos: () => [],
        getAllWorktreeMeta: () => ({}),
        getFolderWorkspaces: () => [folderRecord],
        getFolderWorkspace: (id) => (id === HOME_FOLDER_ID ? folderRecord : undefined),
        updateFolderWorkspace: (id, patch) => {
          if (id === HOME_FOLDER_ID) {
            folderRecord = { ...folderRecord, ...patch }
          }
        }
      }
    let seam: ExternalConversationSeam | null = null
    const makeSeam = () => {
      seam?.dispose('connectors_disabled')
      seam = new ExternalConversationSeam({
        store: linkStore,
        receipts: new DeliveryReceipts(() => d),
        onWorkspaceRemoved: () => () => {},
        readHookRow: () => null,
        onAgentPaneChange: () => () => {},
        chatHost: () => asStub<ConversationChat>(r.host)
      })
      return seam
    }
    const tabPeople = new Map<string, TabPerson[]>()
    const itemWrites = new BotItemWriteRevisions()
    const publishedTabs: { person: string; sessionId: string; activate: boolean }[] = []
    const beforeTabGoes: { run?: () => Promise<unknown> } = {}
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      requireStore: () => linkStore,
      bots: {
        enabled: () => true,
        list: () => bots,
        assertEnabled: () => {},
        setHome: async () => bots[0]!
      },
      botWork: { pullRequests: async () => [] },
      parts: {
        chats: {
          chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
          chatTabPersonOf: () => 'owner' as const,
          publishStructuredAgentSessionTab: async (input: {
            person: string
            sessionId: string
            activate: boolean
          }) => {
            publishedTabs.push(input)
            await r.host.tabs.setSessionTabVisibility(input.sessionId, true)
          },
          captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
          currentLocalStructuredSessionPresentation: () => null,
          retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
          removeCapturedStructuredSessionSavedTabs: vi.fn()
        },
        tabClose: {
          closeChatTabs: async () => {
            await beforeTabGoes.run?.()
            return { hostList: true }
          }
        }
      },
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      teammateOfTerminalHandle: (handle: string) =>
        handle === 'mate-terminal' ? { botId: 'bot-2100', accountId: 'acct-mate' } : null,
      listAutomations: () => automations,
      listAutomationRuns: () => [],
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExternalConversationSeam: () =>
        seam ?? {
          linkForSession: (id: string) => (linked.has(id) ? { sessionId: id } : undefined)
        },
      botItems: { itemWrites, existingStore: async () => asyncItemsRemote(store) }
    })
    const close = async (
      chatIds: string[],
      from?: OrcaSessionId,
      terminalHandle?: string,
      options?: { allowConnector?: boolean }
    ) => {
      const { chats } = await BOT_CHATS_CLOSE_METHOD.handler(
        {
          bot: 'Finish Bot',
          chatIds,
          ...(from ? { callerSessionId: from } : {}),
          ...(options?.allowConnector ? { allowConnector: true } : {})
        },
        asStub<RpcContext>({
          runtime,
          caller: { kind: 'local-cli' },
          callerScope: { kind: 'host' },
          ...(terminalHandle ? { orchestrationCompatibilityEvidence: { terminalHandle } } : {})
        })
      )
      return chats.map((chat) => (chat.status === 'refused' ? chat.reason : chat.status))
    }
    const place = (id: string) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
    const setLinks = (next: ExternalConversationLink[]) => {
      folderRecord = { ...folderRecord, externalConversations: next }
    }
    const getLinks = () => folderRecord.externalConversations ?? []
    const makeConnectorHost = (): ExternalConversationHost => ({
      chat: {
        current: () => asStub<ConversationChat>(r.host),
        ensure: async () => asStub<ConversationChat>(r.host),
        onChanged: () => () => {}
      },
      bots: runtimeBotConversations(runtime)
    })
    return {
      r,
      d,
      store,
      bots,
      automations,
      linked,
      tabPeople,
      itemWrites,
      beforeTabGoes,
      publishedTabs,
      makeSeam,
      setLinks,
      getLinks,
      makeConnectorHost,
      close,
      place
    }
  }

  it('leaves every chat that is still needed open, and says why', async () => {
    const { r, d, store, automations, linked, tabPeople, close, place } = await setup()
    expect(await close([HOME])).toEqual(['It is a Home Chat.'])
    expect(await close([TASK_CHAT], TASK_CHAT)).toEqual(['It is the chat you are asking from.'])

    linked.add(TASK_CHAT)
    expect(await close([TASK_CHAT])).toEqual([
      'It answers a conversation in another app, such as Slack.'
    ])
    linked.clear()

    automations.push(makeAuto('auto', 'bot-2100', TASK_CHAT, false))
    expect(await close([TASK_CHAT])).toEqual(['An automation runs in it.'])
    automations.length = 0

    d.db
      .prepare('INSERT INTO open_bot_requests (from_handle, message_id) VALUES (?, ?)')
      .run(formatOrcaSessionAddress(TASK_CHAT), 'msg-open')
    expect(await close([TASK_CHAT])).toEqual([
      'It has running workers, unread mail or an unanswered request.'
    ])
    d.db.prepare("DELETE FROM open_bot_requests WHERE message_id = 'msg-open'").run()

    const item = addOpenItem(store, 'bot-2100', TASK_CHAT)
    expect(await close([TASK_CHAT])).toEqual(['It has open items.'])
    store.close(item, 'canceled', 'No longer needed', BOT_ACTOR, undefined)

    tabPeople.set(TASK_CHAT, ['owner', 'teammate:finish-bot:acct-mate'])
    expect(await close([TASK_CHAT])).toEqual(['A teammate has it open.'])
    tabPeople.clear()

    const leave = await r.host.subscribe({ id: 'viewer', sessionId: TASK_CHAT, emit: () => {} })
    expect(await close([TASK_CHAT])).toEqual(['Someone is looking at it.'])
    leave()

    const turn = await r.workingSend()
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    await r.settleAccepted(turn, 'done')
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)
    expect(place(TASK_CHAT)).toBe('tab')

    // One that stays open does not hold up the others.
    expect(await close([HOME, `chat:${TASK_CHAT}`, TASK_CHAT])).toEqual([
      'It is a Home Chat.',
      'closed',
      'already-closed'
    ])
    expect(place(TASK_CHAT)).toBe('closed')
  })

  it('leaves a loaded chat open when an owner claims it during the close read', async () => {
    const { r, close, place } = await setup()
    await r.host.close(TASK_CHAT, 'evict')
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    await r.host.conversation(TASK_CHAT)
    const { reads } = r.host.collaboratorsForTests().sessions.get(TASK_CHAT)!.journal
    const readInput = reads.input
    vi.spyOn(reads, 'input').mockImplementationOnce(async (...args) => {
      const answer = await readInput(...args)
      const settled = r.store.getConversation(TASK_CHAT)!
      vi.spyOn(r.store, 'getConversation').mockReturnValue({
        ...settled,
        ownerObservation: { ...settled.ownerObservation, claimStatus: 'live' }
      })
      return answer
    })
    expect(await close([TASK_CHAT])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
  })

  it("closes another of the owner's bots' chats, and never across to or from a teammate", async () => {
    const { r, d, bots, close, place } = await setup()
    d.botConversationActsFor.recordBotConversationActsFor(MATE_CHAT, { actsFor: [MATE] })
    expect(await attachChat(r.host, MATE_CHAT, 'thread-mate')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(MATE_CHAT, true)
    bots[0] = { ...bots[0]!, shares: [MATE_SHARE] }
    expect(await close([MATE_CHAT], OTHER_HOME)).toEqual(["It is a teammate's chat."])
    await expect(close([TASK_CHAT], MATE_CHAT)).rejects.toThrow("Only the owner's own bots")
    await expect(close([TASK_CHAT], OTHER_HOME, 'mate-terminal')).rejects.toThrow(
      "Only the owner's own bots"
    )
    expect(place(TASK_CHAT)).toBe('tab')
    expect(await close([TASK_CHAT], OTHER_HOME)).toEqual(['closed'])
  })

  it('closes an idle owner connector side chat only with --allow-connector, preserves link/history, and reopens its tab once on a cold inbound delivery', async () => {
    const { r, publishedTabs, makeSeam, setLinks, getLinks, makeConnectorHost, close, place } =
      await setup()
    await r.store.backfillBackgroundSessions(() => false)
    setLinks([SLACK_LINK])
    const seam1 = makeSeam()

    const first = r.send('Prior audit question.')
    await first.result
    await eventually(() =>
      expect(r.dispatch.mock.calls.some(([c]) => c.clientMessageId === first.id)).toBe(true)
    )
    await r.settleAccepted(first.id, 'turn-prior')

    expect(await close([TASK_CHAT])).toEqual([
      'It answers a conversation in another app, such as Slack.'
    ])
    const allow = { allowConnector: true }
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
    expect(r.store.isSessionExplicitlyClosed(TASK_CHAT)).toBe(true)
    expect(getLinks()).toMatchObject([{ externalId: SLACK_KEY.externalId, sessionId: TASK_CHAT }])
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual(['already-closed'])

    // Cold restart from disk + fresh seam + receipted inbound delivery reopens history and owner tab once without focus.
    seam1.dispose('connectors_disabled')
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    await r.store.backfillBackgroundSessions(() => false)
    const seam2 = makeSeam()
    const connectorHost = makeConnectorHost()
    const dispatchesBefore = r.dispatch.mock.calls.length
    const sendFollowUp = () =>
      seam2.send(connectorHost, SLACK_KEY, 'reopen-delivery-1', { text: 'Follow-up after close' })

    expect(await sendFollowUp()).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(r.dispatch.mock.calls).toHaveLength(dispatchesBefore + 1))

    expect(publishedTabs).toEqual([
      {
        person: 'owner',
        workspaceId: folderWorkspaceKey(HOME_FOLDER_ID),
        sessionId: TASK_CHAT,
        agent: 'codex',
        activate: false
      }
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    expect(getLinks()).toMatchObject([{ externalId: SLACK_KEY.externalId, sessionId: TASK_CHAT }])

    const history = await r.host.history({ sessionId: TASK_CHAT, direction: 'tail' })
    expect(history.ok).toBe(true)
    if (history.ok) {
      const texts = history.page.items.flatMap((item) =>
        item.body.kind === 'message'
          ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
          : []
      )
      expect(texts.some((text) => text.includes('Prior audit question.'))).toBe(true)
      expect(texts.some((text) => text.includes('Follow-up after close'))).toBe(true)
    }

    // Replaying the same receipt must not dispatch again or publish another tab.
    expect(await sendFollowUp()).toEqual({ outcome: 'accepted' })
    expect(r.dispatch.mock.calls).toHaveLength(dispatchesBefore + 1)
    expect(publishedTabs).toHaveLength(1)
    seam2.dispose('connectors_disabled')
  })

  it('refuses connector close on pending reply outbox rows, link/item races, and teammate chats in a mixed batch', async () => {
    const { r, d, store, bots, itemWrites, makeSeam, setLinks, close, place } = await setup()
    await r.store.backfillBackgroundSessions(() => false)
    setLinks([SLACK_LINK])
    const seam = makeSeam()
    const allow = { allowConnector: true }
    const replies = r.store.connectorReplies()
    const baseReply = { account: 'acct-1', prose: 'Pending answer', filledAt: 1_700_000_000_100 }
    expect(
      await replies.enqueueFilled({
        ...baseReply,
        deliveryId: 'other-reply-1',
        conversation: { source: 'slack', externalId: 'T_OTHER:C_OTHER:1:U_BOT' },
        sessionId: OTHER_HOME
      })
    ).toBe(true)
    expect(
      await replies.enqueueFilled({
        ...baseReply,
        deliveryId: 'own-reply-1',
        conversation: SLACK_KEY,
        sessionId: TASK_CHAT
      })
    ).toBe(true)
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    await replies.sent([{ account: 'acct-1', deliveryId: 'own-reply-1' }])

    const { reads } = r.host.collaboratorsForTests().sessions.get(TASK_CHAT)!.journal
    const readInput = reads.input
    const raceDuringRead = (act: () => void) =>
      vi.spyOn(reads, 'input').mockImplementationOnce(async (...args) => {
        const answer = await readInput(...args)
        act()
        return answer
      })
    raceDuringRead(() =>
      setLinks([{ ...SLACK_LINK, externalId: 'T_CLOSE:C_CLOSE:1700000009.000900:U_BOT' }])
    )
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It changed while it was being closed. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    setLinks([SLACK_LINK])

    let racedItemUid = ''
    raceDuringRead(() => {
      racedItemUid = addOpenItem(store, 'bot-2100', TASK_CHAT)
      itemWrites.bump()
    })
    expect(await close([TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It changed while it was being closed. Try again.'
    ])
    store.close(racedItemUid, 'canceled', 'Cleanup', BOT_ACTOR, undefined)

    d.botConversationActsFor.recordBotConversationActsFor(MATE_CHAT, { actsFor: [MATE] })
    expect(await attachChat(r.host, MATE_CHAT, 'thread-mate')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(MATE_CHAT, true)
    bots[0] = { ...bots[0]!, shares: [MATE_SHARE] }
    expect(await close([HOME, MATE_CHAT, TASK_CHAT], undefined, undefined, allow)).toEqual([
      'It is a Home Chat.',
      "It is a teammate's chat.",
      'closed'
    ])
    expect(place(TASK_CHAT)).toBe('closed')
    seam.dispose('connectors_disabled')
  })
})
