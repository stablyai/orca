import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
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
import { larkConversationExternalId } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makePromptSeam() {
  const listeners = new Set<ConversationWatchListener>()
  let nextAnswerOutcome: Delivery | null = null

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
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return {
    seam,
    emit: (event: ConversationEvent) => listeners.forEach((listener) => listener(event)),
    setNextAnswerOutcome: (delivery: Delivery | null) => {
      nextAnswerOutcome = delivery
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

    const bots: Bot[] = [makeTestBot({ id: 'bot-scout', name: 'Scout', members: [] })]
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

  it('greys out open cards when answered in Orca, superseded, turn-ended, or clicked while stale', async () => {
    const { server, service, fake } = await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_retire')
    const base = {
      conversation: { source: 'lark' as const, externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm'
    }

    // 1) Answered in Orca (approval with option label).
    const approval: ConnectorPrompt = {
      promptId: 'prompt_orca_ans',
      kind: 'approval',
      tool: 'Bash',
      summary: '`pnpm test`',
      options: [{ id: 'allow', label: 'Allow' }],
      raisedBy: 'conversation'
    }
    fake.emit({ ...base, kind: 'prompt', prompt: approval })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Bash'))).toBe(true)
    )
    const approvalOp = server.ops.find((op) => op.content?.includes('Approve Bash'))!
    fake.emit({ ...base, kind: 'prompt', prompt: approval, answered: true, answeredWith: 'Allow' })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === approvalOp.messageId)
      ).toBe(true)
    )
    const approvalPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === approvalOp.messageId
    )!
    const approvalCard = JSON.parse(approvalPatch.content ?? '{}')
    expect(approvalCard.header?.template).toBe('grey')
    expect(approvalCard.body?.elements?.some((el: { tag?: string }) => el.tag === 'button')).toBe(
      false
    )
    expect(approvalPatch.content).toContain('✓ Allow in Orca')
    expect(service.router.hasPendingPrompt(externalId, 'prompt_orca_ans')).toBe(false)

    // 2) Superseded by a newer prompt on the same conversation.
    const first: ConnectorPrompt = {
      promptId: 'prompt_sup_1',
      kind: 'question',
      header: 'Pick target',
      question: 'Which environment?',
      options: [{ id: '1', label: 'Staging' }],
      raisedBy: 'conversation'
    }
    const second: ConnectorPrompt = {
      promptId: 'prompt_sup_2',
      kind: 'approval',
      tool: 'Write',
      summary: 'write file',
      options: [{ id: 'allow', label: 'Allow' }],
      raisedBy: 'conversation'
    }
    fake.emit({ ...base, kind: 'prompt', prompt: first })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Pick target'))).toBe(true)
    )
    const firstOp = server.ops.find((op) => op.content?.includes('Pick target'))!
    fake.emit({ ...base, kind: 'prompt', prompt: second })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === firstOp.messageId)
      ).toBe(true)
    )
    const supPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === firstOp.messageId
    )!
    expect(JSON.parse(supPatch.content ?? '{}').header?.template).toBe('grey')
    expect(supPatch.content).toContain('This prompt is no longer pending.')
    expect(supPatch.content).not.toContain('Answered in Orca')
    expect(service.router.hasPendingPrompt(externalId, 'prompt_sup_1')).toBe(false)

    // 3) Late turn-ended from turn N does NOT retire turn N+1's live approval; turn N+1's own end retires it.
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Write'))).toBe(true)
    )
    const secondOp = server.ops.find((op) => op.content?.includes('Approve Write'))!
    fake.emit({ ...base, kind: 'turn-started', at: 100 })
    fake.emit({ ...base, kind: 'turn-started', at: 200 })
    fake.emit({
      ...base,
      kind: 'turn-ended',
      turnId: 100,
      stopReason: 'success',
      stateOnly: true,
      at: 210
    })
    fake.emit({
      ...base,
      kind: 'turn-ended',
      turnId: null,
      stopReason: 'success',
      stateOnly: true,
      at: 211
    })
    expect(service.router.hasPendingPrompt(externalId, 'prompt_sup_2')).toBe(true)
    expect(
      server.ops.some((op) => op.kind === 'patch' && op.messageId === secondOp.messageId)
    ).toBe(false)

    fake.emit({
      ...base,
      kind: 'turn-ended',
      turnId: 200,
      stopReason: 'cancellation',
      stateOnly: true,
      at: 220
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === secondOp.messageId)
      ).toBe(true)
    )
    const endPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === secondOp.messageId
    )!
    expect(JSON.parse(endPatch.content ?? '{}').header?.template).toBe('grey')
    expect(endPatch.content).toContain('This prompt is no longer pending.')
    expect(endPatch.content).not.toContain('Answered in Orca')
    expect(service.router.hasPendingPrompt(externalId, 'prompt_sup_2')).toBe(false)

    // 4) Stale click on an already-retired card returns existing toast + grey buttonless replacement card.
    const staleAck = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'prompt_sup_2', optionId: 'allow' }
      },
      context: { open_message_id: secondOp.messageId, open_chat_id: 'oc_dm_retire' }
    })
    expect(staleAck.ackData).toMatchObject({
      toast: { type: 'info', content: 'This prompt has already been resolved.' },
      card: {
        type: 'raw',
        data: {
          header: { template: 'grey' },
          body: {
            elements: [{ tag: 'markdown', content: 'This prompt has already been resolved.' }]
          }
        }
      }
    })

    // 5) Prompt still in memory but refused as prompt_not_pending: removed and replaced with grey card.
    const staleOpen: ConnectorPrompt = {
      promptId: 'prompt_stale_refused',
      kind: 'approval',
      tool: 'Read',
      summary: 'read secret.txt',
      options: [{ id: 'allow', label: 'Allow' }],
      raisedBy: 'conversation'
    }
    fake.emit({ ...base, kind: 'prompt', prompt: staleOpen })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Read'))).toBe(true)
    )
    const staleOpenOp = server.ops.find((op) => op.content?.includes('Approve Read'))!
    fake.setNextAnswerOutcome({ outcome: 'refused', reason: 'prompt_not_pending' })
    const refusedAck = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'prompt_stale_refused', optionId: 'allow' }
      },
      context: { open_message_id: staleOpenOp.messageId, open_chat_id: 'oc_dm_retire' }
    })
    expect(refusedAck.ackData).toMatchObject({
      toast: { type: 'info', content: 'This prompt is no longer pending.' },
      card: {
        type: 'raw',
        data: {
          header: { template: 'grey' },
          body: {
            elements: [{ tag: 'markdown', content: 'This prompt is no longer pending.' }]
          }
        }
      }
    })
    expect(service.router.hasPendingPrompt(externalId, 'prompt_stale_refused')).toBe(false)
  })
})
