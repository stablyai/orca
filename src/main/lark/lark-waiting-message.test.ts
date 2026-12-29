// A message still waiting to start: a Stop, a removal or a disconnect keeps it from its chat.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import type { ConversationBots } from '../external-conversations/external-conversation-bots'
import type {
  ConversationChat,
  ConversationChatHost
} from '../external-conversations/external-conversation-chat'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { quietSeamDeps } from '../external-conversations/external-conversation-seam-deps.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { LarkRestClient } from './lark-rest-client'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const FOLDER = 'folder-scout'
const HISTORY_MS = 400

type Folder = ReturnType<NonNullable<ExternalConversationLinkStore['getFolderWorkspaces']>>[number]

/** The real conversation queue and Stop, over a chat that only records what reached it. */
function realSeam() {
  let folder: Folder = { id: FOLDER }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: () => folder,
    updateFolderWorkspace: (_id, patch) => void (folder = { ...folder, ...patch })
  }
  const taken: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a delivery and a Stop use.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    send: async (_caller: unknown, { envelope, body }: { envelope: object; body: object }) => {
      taken.push(JSON.stringify(body))
      return { ok: true, value: { ...envelope, submission: { dispatchState: 'accepted' } } }
    },
    currentWork: async () => null,
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } })
  } as unknown as ConversationChat
  const chatHost: ConversationChatHost = {
    current: () => chat,
    ensure: async () => chat,
    onChanged: () => () => {}
  }
  let sessions = 0
  const bots: ConversationBots = {
    refusal: () => null,
    open: async () => ({
      worktreeId: folderWorkspaceKey(FOLDER),
      sessionId: `session-${++sessions}`,
      agent: 'claude'
    }),
    workLinks: async () => []
  }
  const db = new OrchestrationDb(':memory:')
  const seam = new ExternalConversationSeam(
    quietSeamDeps({
      store,
      receipts: new DeliveryReceipts(() => db),
      chatHost: () => chat
    })
  )
  const host = { chat: chatHost, bots }
  const dispose = () => {
    seam.dispose('connectors_disabled')
    db.close()
  }
  return { seam, host, taken, dispose }
}

describe('a Lark message that waits to start', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  const cleanups: (() => void)[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    await cleanupTopicHarness(tracker)
    cleanups.splice(0).forEach((clean) => clean())
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
  })

  async function world() {
    const h = await createTopicHarness(tracker, { listMessagesDelayMs: HISTORY_MS })
    const { seam, host, taken, dispose } = realSeam()
    cleanups.push(dispose)
    Object.assign(h.fake.seam, {
      start: (_: unknown, ...args: never[]) => Reflect.apply(seam.start, seam, [host, ...args]),
      send: (_: unknown, ...args: never[]) => Reflect.apply(seam.send, seam, [host, ...args]),
      cancel: (_: unknown, ...args: never[]) => Reflect.apply(seam.cancel, seam, [host, ...args]),
      linkedChat: seam.linkedChat,
      receipts: seam.receipts
    })
    const ask = (id: string, senderOpenId = 'ou_owner_ada') =>
      h.push(APP_SCOUT, {
        id,
        threadId: 'omt_t',
        rootId: 'om_root',
        text: `@_user_1 ask ${id}`,
        senderOpenId
      })
    const reached = (id: string) => taken.some((body) => body.includes(`ask ${id}`))
    const reading = (count: number) =>
      vi.waitFor(() => expect(h.server.listMessagesRequests.length).toBe(count))
    const card = () =>
      vi.waitFor(() => {
        const op = h.server.ops.find((o) => o.content?.includes('"action":"stop"'))
        expect(op?.messageId).toBeTruthy()
        return op!.messageId!
      })
    const handled = vi.spyOn(h.service.router, 'handleMessage')
    const settle = async (messages: number) => {
      await vi.waitFor(() => expect(handled).toHaveBeenCalledTimes(messages))
      await Promise.all(handled.mock.results.map((result) => result.value))
    }
    return { ...h, ask, taken, reached, reading, card, settle }
  }

  it('never starts after Stop on its card', async () => {
    const w = await world()
    await w.ask('om_1')
    const cardId = await w.card()
    await w.reading(1)
    const answered = await w.service.router.handleCardAction({
      appId: APP_SCOUT,
      openMessageId: cardId,
      openChatId: 'oc_topic_grp',
      operatorOpenId: 'ou_owner_ada',
      actionValue: { action: 'stop', externalId: `${APP_SCOUT}:omt_t` }
    })
    expect(JSON.stringify(answered)).toContain('Stopping')
    await w.settle(1)
    expect(w.taken).toEqual([])
    expect(w.server.ops.some((o) => o.kind === 'delete' && o.messageId === cardId)).toBe(true)
    await w.ask('om_2')
    await w.settle(2)
    expect(w.reached('om_2')).toBe(true)
  })

  it.each(['behind another message', 'while its topic is read'])(
    'never starts once its sender is removed %s',
    async (when) => {
      const w = await world()
      const queued = when === 'behind another message'
      if (queued) {
        await w.ask('om_1')
      }
      await w.ask('om_2', 'ou_member_sam')
      await w.reading(1)
      w.bots[0] = { ...w.bots[0]!, members: [] }
      await w.settle(queued ? 2 : 1)
      expect(w.taken).toHaveLength(queued ? 1 : 0)
      expect(w.reached('om_2')).toBe(false)
    }
  )

  it.each([false, true])(
    'never starts once its app is disconnected (connected anew: %s)',
    async (anew) => {
      const w = await world()
      await w.ask('om_1')
      await w.ask('om_2')
      await w.reading(1)
      await w.service.disconnectApp(APP_SCOUT, { deleteCredentials: true })
      if (anew) {
        await w.service.connectApp(
          await w.credStore.saveApp({
            appId: APP_SCOUT,
            appSecret: 'sec_scout_1',
            region: 'lark',
            botId: 'bot-scout',
            ownerOpenId: 'ou_owner_ada',
            botOpenId: 'ou_bot_scout',
            botName: 'Scout'
          })
        )
      }
      await w.settle(2)
      expect(w.taken).toEqual([])
    }
  )

  it('never posts a file whose app is disconnected during its upload', async () => {
    const w = await world()
    const { uploadFile } = LarkRestClient.prototype
    vi.spyOn(LarkRestClient.prototype, 'uploadFile').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      const uploading = uploadFile.call(this, input)
      await w.service.disconnectApp(APP_SCOUT, { deleteCredentials: true })
      return uploading
    })
    const file = { path: import.meta.filename, name: 'report.txt', isImage: false }
    const result = await w.service.bridge.sendFiles(`${APP_SCOUT}:oc_dm`, 'reply_1', [file])
    expect(result).toEqual({ sent: 0, failed: 'unreachable' })
    expect(w.server.uploads).toHaveLength(1)
    expect(w.server.ops).toEqual([])
  })
})
