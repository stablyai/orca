// A teammate's held message runs through the real dispatcher as their share device: the share
// allowlist, chat guard and structured-session gates admit it, and it reaches the chat's send. A
// held new chat and a live New chat naming the same id open one chat, whichever comes first.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import {
  sealBotTeamShareHeldMessage,
  type BotTeamShareHeldMessage
} from '#shared/bots/sharing/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { PhoneAccountAccess } from '../../../phone-account-access/phone-account-access'
import { TeammatePhones } from '../../../phone-account-access/teammate-phones'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { BotShareDevice } from './pairing/bot-share-device-store'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import type * as ChatSession from '../../../bots/chats/bot-chat-session'
import type * as ChatTreeHost from '../../../bots/chat-tree/bot-chat-tree-host'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'

withTeamSharingOn()

// Making a chat needs a real agent: stood in for, recording whom it acts for as the real one does.
const started = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../../bots/chats/bot-chat-session', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatSession>()),
  startBotSession: vi.fn(
    async (runtime: OrcaRuntimeService, _bot: Bot, input: { actsFor: { actsFor: [] } }) => {
      const id = chatId(++started.count)
      runtime.parts.orchestration
        .getOrchestrationDb()
        .botConversationActsFor.recordBotConversationActsFor(id, input.actsFor)
      return id
    }
  )
}))
vi.mock('../../../bots/chat-tree/bot-chat-tree-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatTreeHost>()),
  openEmptyBotChat: vi.fn(async () => null)
}))

function chatId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}
const OWN_CHAT = chatId(100)
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const person = (userId: string) => ({
  kind: 'person' as const,
  source: 'orca' as const,
  userId,
  workspaceId: null,
  role: 'member' as const
})
const share = (accountId: string, name: string) => ({
  kind: 'account',
  shareId: `share-${accountId}`,
  accountId,
  name,
  email: `${name.toLowerCase()}@example.com`,
  addedAt: 1
})

class HeldMessageServer extends OrcaRuntimeRpcServer {
  /** A live call from the device, as its socket would make it. */
  callAs(device: BotShareDevice, method: string, params: unknown): Promise<unknown> {
    return this.parts.shareRequests.callAs(device, method, params)
  }
}

let userDataPath: string
let db: OrchestrationDb
let runtime: OrcaRuntimeService
let server: HeldMessageServer
let sends: { envelope: { sessionId: string; clientOperationId: string } }[]
const devices: Record<string, { keys: nacl.SignKeyPair; row: BotShareDevice }> = {}

beforeEach(async () => {
  started.count = 0
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-held-dispatch-'))
  runtime = new OrcaRuntimeService()
  db = new OrchestrationDb(join(userDataPath, 'orchestration.db'))
  vi.spyOn(runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)
  vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb').mockReturnValue(db)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.bots.records, 'assertEnabled').mockReturnValue(undefined)
  const bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    shares: [share('acct-alice', 'Alice'), share('acct-bob', 'Bob')]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the share checks, guard and start read only a bot's id, home folder and shares.
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([bot] as unknown as Bot[])
  db.botConversationActsFor.recordBotConversationActsFor(OWN_CHAT, {
    actsFor: [person('acct-alice')]
  })
  sends = []
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers this reaches read only these.
    {
      deps: {
        store: {
          listConversations: () => [],
          getConversation: () => ({
            location: { workspaceId: folderWorkspaceKey('home-1') },
            currentFence: 1
          })
        }
      },
      reads: { sessionAgent: () => 'claude' },
      historyItem: async () => null,
      subscribeStatus: () => () => {},
      send: async (_caller: unknown, params: (typeof sends)[number]) => {
        sends.push(params)
        return {
          ok: true,
          value: { clientMessageId: params.envelope.clientOperationId, queued: {} }
        }
      }
    } as unknown as StructuredAgentSessionHost
  )
  server = new HeldMessageServer({ runtime, userDataPath, enableWebSocket: true, wsPort: 0 })
  await server.start()
  for (const accountId of ['acct-alice', 'acct-bob']) {
    const keys = nacl.sign.keyPair()
    const row = await server.getBotShareDevices()!.add({
      botId: 'bot-1',
      accountId,
      scope: 'runtime',
      devicePublicKeyB64: b64(keys.publicKey)
    })
    devices[accountId] = { keys, row }
  }
})

afterEach(async () => {
  await server.stop()
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(userDataPath, { recursive: true, force: true })
})

async function deliverHeld(
  accountId: string,
  chat: BotTeamShareHeldMessage['chat'],
  clientMessageId = 'msg-1'
) {
  const { keys } = devices[accountId]!
  const shareId = `share-${accountId}`
  const sealed = await sealBotTeamShareHeldMessage(NODE_PAIRED_E2EE_PRIMITIVES, {
    hostKey: server.getE2EEPublicKey()!,
    message: {
      v: 1,
      shareId,
      botId: 'bot-1',
      chat,
      clientMessageId,
      text: 'Can you check the build?',
      attachments: [],
      sentAt: 1,
      devicePublicKey: b64(keys.publicKey)
    },
    sign: async (bytes) => nacl.sign.detached(bytes, keys.secretKey)
  })
  return await server.deliverBotShareHeldMessage({
    kind: 'share_send',
    deliveryId: `d-${clientMessageId}`,
    expiresAt: 10,
    conversation: { source: 'orca', externalId: shareId },
    shareId,
    botId: 'bot-1',
    accountId,
    clientMessageId,
    sealed
  })
}

const Started = z.object({ sessionId: z.string() })
const liveStart = async (accountId: string, newChatId: string) =>
  Started.parse(
    await server.callAs(devices[accountId]!.row, 'bots.session.start', {
      botId: 'bot-1',
      newChatId
    })
  )

describe('a held message through the dispatcher', () => {
  it('is taken from a phone without a pass that counts, and refused once its sign-in ended', async () => {
    const keys = nacl.sign.keyPair()
    // Its record isn't gone yet.
    const teammates = new TeammatePhones({ passes: { verify: vi.fn() }, endPhones: () => {} })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a held message reads only the teammates' phones.
    runtime.parts.bots.phoneAccess = { teammates } as unknown as PhoneAccountAccess
    const accountPhone = { accountId: 'acct-alice', sessionId: 'rtf_alice', phoneKey: 'key' }
    const row = await server.getBotShareDevices()!.add({
      botId: 'bot-1',
      accountId: 'acct-alice',
      scope: 'mobile',
      accountPhone,
      devicePublicKeyB64: b64(keys.publicKey)
    })
    devices['acct-alice'] = { keys, row }
    teammates.heard(['rtf_other'])
    expect(await deliverHeld('acct-alice', { sessionId: OWN_CHAT })).toEqual({
      outcome: 'accepted'
    })
    // It won the phone no time: a live call still needs its pass.
    expect(server['parts'].teammateDevices.phones.refuses(accountPhone, 'agentSession.send')).toBe(
      true
    )

    teammates.heard(['rtf_alice'])
    expect(await deliverHeld('acct-alice', { sessionId: OWN_CHAT }, 'msg-2')).toEqual({
      outcome: 'refused',
      reason: 'unknown_device'
    })
    expect(sends).toHaveLength(1)
    expect(await deliverHeld('acct-bob', { newChatId: 'new-1' })).toEqual({ outcome: 'accepted' })
  })

  it('never hands one teammate the chat another opened with the same new-chat id', async () => {
    const alices = (await liveStart('acct-alice', 'new-1')).sessionId
    const bobs = (await liveStart('acct-bob', 'new-1')).sessionId
    expect(bobs).not.toBe(alices)
    await deliverHeld('acct-bob', { newChatId: 'new-1' })
    expect(sends.map((send) => send.envelope.sessionId)).toEqual([bobs])
  })
})
