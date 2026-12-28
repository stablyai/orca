import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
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
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeBot,
  TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'

export const OTHER_HOME = testChatId(50)
export const MATE_CHAT = testChatId(51)
export const SLACK_KEY: ConversationKey = {
  source: 'slack',
  externalId: 'T_CLOSE:C_CLOSE:1700000001.000100:U_BOT'
}
export const SLACK_LINK: ExternalConversationLink = {
  ...SLACK_KEY,
  sessionId: TASK_CHAT,
  paneKey: chatPaneKey(TASK_CHAT),
  agent: 'codex',
  bot: { kind: 'bot', botId: 'bot-2100' },
  title: 'Release audit',
  createdAt: 1_700_000_000_000
}
export const MATE_SHARE = {
  kind: 'account' as const,
  shareId: 'share-mate',
  accountId: 'acct-mate',
  name: 'Mate',
  email: 'mate@example.com',
  addedAt: 1,
  acceptedAt: 2
}
export const MATE: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-mate',
  name: 'Mate',
  workspaceId: null,
  role: 'member'
}

export async function journalMessageTexts(
  host: QueuedMessageTestRig['host'],
  sessionId: string
): Promise<string[]> {
  const history = await host.history({ sessionId, direction: 'tail' })
  expect(history.ok).toBe(true)
  if (!history.ok) {
    return []
  }
  return history.page.items.flatMap((item) =>
    item.body.kind === 'message'
      ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
}

export async function setupBotChatCloseFixture() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'orca-close-chat-'))
  const d = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
  const store = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite'))
  const r = await createQueuedMessageTestRig({
    sessionId: TASK_CHAT,
    location: botLoc(),
    restartable: true,
    recoveryCapsule: true
  })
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
  let folderRecord: {
    id: string
    externalConversations?: ExternalConversationLink[]
    externalConversationsUnreadable?: true
  } = {
    id: HOME_FOLDER_ID,
    externalConversations: []
  }
  const linkStore: ExternalConversationLinkStore & { getSettings: () => Record<string, never> } = {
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
  let storeOverride: unknown = undefined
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
  const publishedTabs: {
    person: string
    workspaceId: string
    sessionId: string
    agent: string
    activate: boolean
  }[] = []
  const beforeTabGoes: { run?: () => Promise<unknown> } = {}
  const runtime = asRuntime({
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => (storeOverride !== undefined ? storeOverride : linkStore),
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
          workspaceId: string
          sessionId: string
          agent: string
          activate: boolean
          workspaceAuthority?: { check: () => void; committed: () => void }
        }) => {
          input.workspaceAuthority?.check()
          publishedTabs.push({
            person: input.person,
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            agent: input.agent,
            activate: input.activate
          })
          await r.host.tabs.setSessionTabVisibility(input.sessionId, true)
          input.workspaceAuthority?.committed()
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
    folderRecord = { id: HOME_FOLDER_ID, externalConversations: next }
  }
  const setFolderRecord = (next: {
    id: string
    externalConversations?: ExternalConversationLink[]
    externalConversationsUnreadable?: true
  }) => {
    folderRecord = next
  }
  const setStoreOverride = (next: unknown) => {
    storeOverride = next
  }
  const getLinks = () =>
    Array.isArray(folderRecord.externalConversations) ? folderRecord.externalConversations : []
  const makeConnectorHost = (): ExternalConversationHost => ({
    chat: {
      current: () => asStub<ConversationChat>(r.host),
      ensure: async () => asStub<ConversationChat>(r.host),
      onChanged: () => () => {}
    },
    bots: runtimeBotConversations(runtime)
  })
  const dispose = async () => {
    seam?.dispose('connectors_disabled')
    setStructuredAgentSessionHost(null)
    await r.dispose()
    d.close()
    store.dispose()
    rmSync(tmpDir, { recursive: true, force: true })
  }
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
    setFolderRecord,
    setStoreOverride,
    getLinks,
    makeConnectorHost,
    close,
    place,
    dispose
  }
}
