import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'
import { larkConversationExternalId } from './lark-message-text'
import { larkOwnerDmContainer } from './lark-owner-dm-key'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makePromptSeam() {
  const listeners = new Set<ConversationWatchListener>()
  let nextAnswerOutcome: Delivery | null = null
  let openAsync: { itemId: string; text: string; header?: string } | null = null

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods exercised by prompt lifecycle tests.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: () => null,
    answer: async () => {
      const outcome = nextAnswerOutcome ?? ({ outcome: 'accepted' } as const)
      nextAnswerOutcome = null
      return outcome
    },
    openAsyncQuestion: async () => openAsync,
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return {
    seam,
    emit: (event: ConversationEvent) => listeners.forEach((listener) => listener(event)),
    setNextAnswerOutcome: (delivery: Delivery | null) => {
      nextAnswerOutcome = delivery
    },
    setOpenAsync: (q: { itemId: string; text: string; header?: string } | null) => {
      openAsync = q
    }
  }
}

const emptyJournal: ConnectorReplyJournal = {
  read: async () => [],
  readOwed: async () => [],
  fillOutcomes: async () => true,
  sent: async () => undefined
}

describe('Lark prompt lifecycle', () => {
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

  async function createHarness() {
    const dir = mkdtempSync(join(tmpdir(), 'lark-prompt-lifecycle-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        members: [],
        larkApps: [{ appId: APP_SCOUT, region: 'lark', ownerOpenId: 'ou_owner_ada' }]
      })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makePromptSeam()

    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => emptyJournal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)

    return { server, service, stateStore, fake }
  }

  it('keeps local desktop questions private on a selected owner session while posting its connector questions', async () => {
    const { server, service, fake } = await createHarness()
    const app = (await service.credentialStore.getApp(APP_SCOUT))!
    const externalId = larkConversationExternalId(
      APP_SCOUT,
      larkOwnerDmContainer({
        installationId: app.installationId!,
        pairingId: app.ownerDmBindingId!,
        ownerOpenId: 'ou_owner_ada',
        chatId: 'oc_selected_owner',
        sessionId: 'local-owner-chat'
      })
    )
    const emit = (raisedBy: 'orca' | 'conversation', promptId: string, summary: string) =>
      fake.emit({
        kind: 'prompt',
        conversation: { source: 'lark', externalId },
        worktreeId: 'folder:scout',
        paneKey: 'pane:selected-owner',
        prompt: {
          kind: 'approval',
          promptId,
          tool: 'Bash',
          summary,
          raisedBy,
          options: [{ id: 'allow', label: 'Allow' }]
        }
      })
    emit('orca', 'private-desktop-prompt', 'PRIVATE_DESKTOP_PROMPT')
    emit('conversation', 'owner-request-prompt', 'OWNER_REQUEST_PROMPT')
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.targetId === 'oc_selected_owner' && op.content?.includes('OWNER_REQUEST_PROMPT')
        )
      ).toBe(true)
    )
    expect(server.ops.some((op) => op.content?.includes('PRIVATE_DESKTOP_PROMPT'))).toBe(false)
  })

  it('posts prompts without an in-memory turn and masks Orca-raised prompts in groups', async () => {
    const { server, stateStore, fake } = await createHarness()
    const dmExternalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_no_turn')
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_group_saved',
      rootMessageId: 'om_group_root_saved',
      chatId: 'oc_group_saved',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })
    const groupExternalId = larkConversationExternalId(APP_SCOUT, 'omt_group_saved')

    const dmPrompt: ConnectorPrompt = {
      promptId: 'prompt_no_turn_dm',
      kind: 'approval',
      tool: 'Bash',
      summary: '`pnpm lint`',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      raisedBy: 'conversation'
    }
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: dmPrompt
    })
    await vi.waitFor(() =>
      expect(
        server.ops.filter(
          (op) =>
            op.kind === 'send' &&
            op.targetId === 'oc_dm_no_turn' &&
            op.content?.includes('Approve Bash')
        )
      ).toHaveLength(1)
    )

    // Re-emitting the same promptId while open does not duplicate the card.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: dmPrompt
    })

    // Persisted group thread receives conversation-raised prompts without an in-memory turn.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: groupExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:grp',
      prompt: {
        promptId: 'prompt_group_conv',
        kind: 'approval',
        tool: 'Edit',
        summary: 'edit file',
        options: [{ id: 'allow', label: 'Allow' }],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_group_root_saved' &&
            op.content?.includes('Approve Edit')
        )
      ).toBe(true)
    )

    // Group prompt raised in Orca is masked without leaking tool/summary/options.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: groupExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:grp',
      prompt: {
        promptId: 'prompt_orca_group',
        kind: 'approval',
        tool: 'Bash',
        summary: 'SECRET_CMD_VALUE',
        options: [{ id: 'allow', label: 'PRIVATE_OPT' }],
        raisedBy: 'orca'
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_group_root_saved' &&
            op.content?.includes('Needs attention in Orca.')
        )
      ).toBe(true)
    )
    expect(JSON.stringify(server.ops)).not.toMatch(/SECRET_CMD_VALUE|PRIVATE_OPT/)
    expect(
      server.ops.filter(
        (op) =>
          op.kind === 'send' &&
          op.targetId === 'oc_dm_no_turn' &&
          op.content?.includes('Approve Bash')
      )
    ).toHaveLength(1)
  })
  it('closes a card answered in Orca mid-post and refuses stale taps without reopening', async () => {
    const { server, fake } = await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_race')
    const base = {
      conversation: { source: 'lark' as const, externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm'
    }
    const prompt = (promptId: string, tool: string): ConnectorPrompt => ({
      promptId,
      kind: 'approval',
      tool,
      summary: 'run it',
      options: [{ id: 'allow', label: 'Allow' }],
      raisedBy: 'conversation'
    })
    const cardOp = (tool: string) =>
      server.ops.find((op) => op.kind === 'send' && op.content?.includes(`Approve ${tool}`))
    const patches = (messageId: string) =>
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === messageId)

    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const post = LarkRestClient.prototype.sendMessage
    const send = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockImplementationOnce(async function (this: LarkRestClient, input) {
        await held
        return post.call(this, input)
      })
    fake.emit({ ...base, kind: 'prompt', prompt: prompt('prompt_race', 'Race') })
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    fake.emit({
      ...base,
      kind: 'prompt',
      prompt: prompt('prompt_race', 'Race'),
      answered: true,
      answeredWith: 'Allow'
    })
    release()
    await vi.waitFor(() => expect(cardOp('Race')).toBeDefined())
    await vi.waitFor(() => expect(patches(cardOp('Race')!.messageId)).toHaveLength(1))
    expect(patches(cardOp('Race')!.messageId)[0]!.content).toContain('✓ **Allow**')

    fake.emit({ ...base, kind: 'prompt', prompt: prompt('prompt_stale', 'Stale') })
    await vi.waitFor(() => expect(cardOp('Stale')).toBeDefined())
    const answer = vi.spyOn(fake.seam, 'answer')
    const tap = () =>
      server.pushEvent(APP_SCOUT, 'card.action.trigger', {
        operator: { open_id: 'ou_owner_ada' },
        action: {
          tag: 'button',
          value: { action: 'answer', promptId: 'prompt_stale', optionId: 'allow' }
        },
        context: { open_message_id: cardOp('Stale')!.messageId, open_chat_id: 'oc_dm_race' }
      })
    fake.setNextAnswerOutcome({ outcome: 'refused', reason: 'prompt_not_pending' })
    expect((await tap()).ackData).toMatchObject({
      toast: { content: 'This prompt is no longer pending.' },
      card: { data: { header: { template: 'grey' } } }
    })
    expect((await tap()).ackData).toMatchObject({
      toast: { content: 'This prompt is no longer pending.' }
    })
    expect(answer).toHaveBeenCalledTimes(1)
  })
})
