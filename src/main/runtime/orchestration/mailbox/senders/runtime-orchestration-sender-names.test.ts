import { afterEach, expect, it } from 'vitest'
import { makeTestBot } from '../../../../bots/bot.test-fixture'
import type { BotAccountShare } from '../../../../../shared/bots/bot-team-shares'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../../addressing/session-lineage/structured-session-lineage'
import { structuredChatNaming } from './orchestration-sender-name'
import { RuntimeOrchestrationSenderNames } from './runtime-orchestration-sender-names'

const HOME = '00000000-0000-4000-8000-0000000003e5'
const ALICE_HOME = '00000000-0000-4000-8000-00000000a11c'
const CONTINUED = '00000000-0000-4000-8000-000000005098'
const RUN = '00000000-0000-4000-8000-00000000012a'
const UNNAMED = '00000000-0000-4000-8000-00000000000a'
const FIX_CI = '00000000-0000-4000-8000-0000000000f1'
const PLAIN = '00000000-0000-4000-8000-0000000000f2'
const BOT_LOCATION = {
  ...HOST_TEST_LOCATION,
  workspaceId: 'folder:home',
  workspaceKind: 'folder' as const
}
const ALICE: BotAccountShare = {
  kind: 'account',
  shareId: 'share-alice',
  accountId: 'acct-alice',
  name: 'Alice',
  email: 'alice@example.com',
  addedAt: 1,
  acceptedAt: 2,
  homeSessionId: ALICE_HOME
}
const bot = makeTestBot({
  id: 'bot-1',
  name: 'Atlas',
  agent: 'codex',
  chatSessionId: HOME,
  folderWorkspaceId: 'home',
  shares: [ALICE]
})

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

/** A bot home of named and unnamed chats, plus an ordinary chat elsewhere, on the real record store. */
async function rows(botsEnabled = true) {
  const running = await createQueuedMessageTestRig({
    sessionId: HOME,
    location: BOT_LOCATION,
    teammateHomeBots: () => [bot]
  })
  rig = running
  setStructuredAgentSessionHost(running.host)
  const { store } = running
  const chats: [string, typeof BOT_LOCATION | typeof HOST_TEST_LOCATION][] = [
    [ALICE_HOME, BOT_LOCATION],
    [CONTINUED, BOT_LOCATION],
    [RUN, BOT_LOCATION],
    [UNNAMED, BOT_LOCATION],
    [FIX_CI, HOST_TEST_LOCATION],
    [PLAIN, HOST_TEST_LOCATION]
  ]
  for (const [sessionId, location] of chats) {
    const attached = await running.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` },
        location
      })
    )
    expect(attached).toMatchObject({ ok: true })
  }
  await store.setUserConversationName(HOME, 'Home', 'rename')
  await store.setUserConversationName(CONTINUED, 'Continued chat', 'rename')
  await store.setUserConversationName(RUN, 'Nightly triage run 12', 'rename')
  await store.setUserConversationName(FIX_CI, 'Fix CI', 'rename')
  const hostStore = { getSettings: () => ({ botsEnabled }), getBots: () => [bot] }
  const names = new RuntimeOrchestrationSenderNames({
    getDb: () => null,
    getHandleRecord: () => undefined,
    getPtyAgents: () => undefined,
    getTerminalPaneKey: () => null,
    getWorkspaceSession: () => undefined,
    getStore: () => hostStore,
    getAgentStatusSnapshotForPane: () => undefined,
    getTrackedTitle: () => null
  })
  const namer = names.agentRowNamer()
  const row = (sessionId: string) =>
    namer({
      paneKey: `pane-${sessionId}`,
      tabId: structuredAgentSessionTabId(sessionId),
      worktreeId: (sessionId === FIX_CI || sessionId === PLAIN ? HOST_TEST_LOCATION : BOT_LOCATION)
        .workspaceId,
      agentType: 'codex'
    })
  const senderName = (sessionId: string) =>
    structuredChatNaming(sessionId, {
      records: readAgentSessionRecordStore(),
      chatTab: () => null,
      store: hostStore
    })?.ownName
  return { row, senderName }
}

it("titles a bot's chat rows by chat, keeping the bot's name on the owner's Home row", async () => {
  const { row, senderName } = await rows()
  expect(row(HOME)).toBe('Atlas')
  expect(row(ALICE_HOME)).toBe('Alice’s Home')
  expect(row(CONTINUED)).toBe('Continued chat')
  expect(row(RUN)).toBe('Nightly triage run 12')
  expect(row(UNNAMED)).toBe('Codex Chat')
  expect(row(FIX_CI)).toBe('Fix CI')
  expect(row(PLAIN)).toBe('Codex Chat')
  // Mail from any of the bot's chats is still signed by the bot.
  expect(senderName(CONTINUED)).toBe('Atlas')
  expect(senderName(UNNAMED)).toBe('Atlas')
})

it('titles every chat by its own name while bots are off', async () => {
  const { row } = await rows(false)
  expect(row(HOME)).toBe('Home')
  expect(row(CONTINUED)).toBe('Continued chat')
})
