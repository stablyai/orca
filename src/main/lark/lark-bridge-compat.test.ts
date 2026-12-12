import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-bridge'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'
import { larkConversationExternalId } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_c1d2e3f4a5b60001'
const APP_PIP = 'cli_c1d2e3f4a5b60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function parseCard(raw: string | undefined): LarkRawRecord {
  const parsed = raw ? asLarkRecord(JSON.parse(raw)) : null
  expect(parsed).not.toBeNull()
  return parsed ?? {}
}

function recordArray(value: unknown): LarkRawRecord[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((entry) => {
    const rec = asLarkRecord(entry)
    return rec ? [rec] : []
  })
}

function makeTestSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const starts: { externalId: string; prompt: string }[] = []
  const sends: { externalId: string; text: string }[] = []
  const answers: { externalId: string; promptId: string; answer: unknown }[] = []

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: { prompt: string }
    ) => {
      linked.add(key.externalId)
      starts.push({ externalId: key.externalId, prompt: input.prompt })
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      msg: { text: string }
    ) => {
      sends.push({ externalId: key.externalId, text: msg.text })
      return { outcome: 'accepted' as const }
    },
    answer: async (
      _host: unknown,
      key: { externalId: string },
      promptId: string,
      answer: unknown
    ) => {
      answers.push({ externalId: key.externalId, promptId, answer })
      return { outcome: 'accepted' as const }
    },
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return {
    seam,
    starts,
    sends,
    answers,
    emit: (event: ConversationEvent) => listeners.forEach((listener) => listener(event))
  }
}

function makeTestReplyJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      for (const k of keys) {
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }
  return { journal, rows }
}

describe('Lark card compatibility and acknowledgement reactions', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createHarness(
    options: {
      pipReactionError?: { httpStatus: number; code: number; msg: string }
    } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-compat-test-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      reactionError: options.pipReactionError
    })
    await server.start()
    servers.push(server)

    const bots = [
      makeTestBot({ id: 'bot-scout', name: 'Scout' }),
      makeTestBot({ id: 'bot-pip', name: 'Pip' })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeTestSeam()
    const replyOutbox = makeTestReplyJournal()
    let nowMs = 1_700_000_000_000

    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      region: 'feishu',
      botId: 'bot-pip',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => replyOutbox.journal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => nowMs
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    return {
      server,
      service,
      fake,
      replyOutbox,
      advanceNow: (ms: number) => {
        nowMs += ms
      }
    }
  }

  it('sends Card JSON 1.0 payloads with action buttons across status, activity, prompt, resolved, and answer cards', async () => {
    const { server, service, fake, replyOutbox, advanceNow } = await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_card_v1')

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_v1',
        chat_id: 'oc_dm_card_v1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check card compatibility' })
      }
    })
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))

    advanceNow(4_000)
    fake.emit({
      kind: 'activity',
      conversation: { source: 'lark', externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:1',
      turnId: 1,
      text: 'Running checks…'
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.content?.includes('Running checks…'))
      ).toBe(true)
    )

    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:1',
      prompt: {
        promptId: 'prompt_v1_1',
        kind: 'approval',
        tool: 'Bash',
        summary: '`pnpm test`',
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Bash'))).toBe(true)
    )

    const promptOp = server.ops.find((op) => op.content?.includes('Approve Bash'))!
    const promptCard = parseCard(promptOp.content)
    const promptAction = recordArray(promptCard.elements).find((el) => el.tag === 'action')
    const allowButton = recordArray(promptAction?.actions).find(
      (btn) => asLarkString(asLarkRecord(btn.text)?.content) === 'Allow'
    )
    expect(allowButton?.value).toEqual({
      action: 'answer',
      promptId: 'prompt_v1_1',
      optionId: 'allow'
    })

    await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: { tag: 'button', value: allowButton?.value },
      context: { open_message_id: promptOp.messageId, open_chat_id: 'oc_dm_card_v1' }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'patch' &&
            op.messageId === promptOp.messageId &&
            op.content?.includes('Answered by ou_owner_ada')
        )
      ).toBe(true)
    )

    replyOutbox.rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_v1',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_v1',
      epoch: 'ep_1',
      messageId: 'm_v1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_v1',
        prose: 'Classic and Next Lark web both render this card.',
        tookMs: 5_000,
        filledAt: 1_700_000_005_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) =>
          op.content?.includes('Classic and Next Lark web both render this card.')
        )
      ).toBe(true)
    )

    const cardOps = server.ops.filter(
      (op) => op.msgType === 'interactive' || (op.kind === 'patch' && op.content)
    )
    expect(cardOps.length).toBeGreaterThanOrEqual(5)
    for (const op of cardOps) {
      const card = parseCard(op.content)
      expect(card.schema).toBeUndefined()
      expect(card.body).toBeUndefined()
      expect(card.config).toEqual({ wide_screen_mode: true, update_multi: true })
      const elements = recordArray(card.elements)
      expect(elements.some((el) => el.tag === 'markdown')).toBe(true)
      expect(elements.some((el) => el.tag === 'button')).toBe(false)
      for (const action of elements.filter((el) => el.tag === 'action')) {
        const buttons = recordArray(action.actions)
        expect(buttons.length).toBeGreaterThan(0)
        for (const button of buttons) {
          expect(button.tag).toBe('button')
          expect(button.behaviors).toBeUndefined()
          expect(asLarkRecord(button.value)).not.toBeNull()
        }
      }
    }
  })

  it('acknowledges messages with a Lark-accepted reaction and omits expected reaction rejections from apiErrors', async () => {
    const { server, service, fake } = await createHarness({
      pipReactionError: { httpStatus: 403, code: 99991672, msg: 'missing reaction scope' }
    })

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_ok',
        chat_id: 'oc_dm_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'ack reaction check' })
      }
    })
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_rx_ok', emojiType: 'OnIt' })
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect((await service.listAppStates()).find((a) => a.appId === APP_SCOUT)?.apiErrors).toEqual(
      []
    )

    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      reactionError: { httpStatus: 400, code: 231001, msg: 'reaction type is invalid.' }
    })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_231001',
        chat_id: 'oc_dm_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'after 231001 rejection' })
      }
    })
    await vi.waitFor(() =>
      expect(fake.sends.some((s) => s.text === 'after 231001 rejection')).toBe(true)
    )

    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      reactionError: {
        httpStatus: 400,
        code: 231017,
        msg: 'This operation is not supported for this message type.'
      }
    })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_231017',
        chat_id: 'oc_dm_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'after 231017 rejection' })
      }
    })
    await vi.waitFor(() =>
      expect(fake.sends.some((s) => s.text === 'after 231017 rejection')).toBe(true)
    )
    expect((await service.listAppStates()).find((a) => a.appId === APP_SCOUT)?.apiErrors).toEqual(
      []
    )

    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_403',
        chat_id: 'oc_dm_pip_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'pip scope error check' })
      }
    })
    await vi.waitFor(async () => {
      const pip = (await service.listAppStates()).find((a) => a.appId === APP_PIP)
      expect(pip?.apiErrors).toContainEqual(
        expect.objectContaining({
          path: '/open-apis/im/v1/messages/om_rx_403/reactions',
          httpStatus: 403,
          code: 99991672
        })
      )
    })
  })
})
