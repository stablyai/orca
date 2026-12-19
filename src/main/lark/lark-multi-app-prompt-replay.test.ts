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
  ConversationSnapshot,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { WatchAudiences } from '../external-conversations/external-conversation-watch-audiences'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore, type LarkAppCredential } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const FIXED_NOW = 1_700_000_000_000
const APP_ALPHA = 'cli_0102030405060708'
const APP_BETA = 'cli_1112131415161718'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

const CRED_ALPHA: LarkAppCredential = {
  appId: APP_ALPHA,
  appSecret: 'sec_alpha_test',
  region: 'lark',
  botId: 'bot-alpha',
  ownerOpenId: 'ou_owner_kim',
  botOpenId: 'ou_bot_alpha',
  botName: 'Alpha',
  updatedAt: '2026-12-15T00:00:00.000Z'
}

const CRED_BETA: LarkAppCredential = {
  appId: APP_BETA,
  appSecret: 'sec_beta_test',
  region: 'lark',
  botId: 'bot-beta',
  ownerOpenId: 'ou_owner_lee',
  botOpenId: 'ou_bot_beta',
  botName: 'Beta',
  updatedAt: '2026-12-15T00:00:00.000Z'
}

type SnapshotConversation = ConversationSnapshot['conversations'][number]

function makeReplaySeam() {
  const audiences = new WatchAudiences(() => false)
  const listeners = new Set<ConversationWatchListener>()
  let pending: SnapshotConversation[] = []

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only seam methods exercised by multi-app prompt replay tests.
  const seam = {
    watch: (host: ExternalConversationHost, listener: ConversationWatchListener) =>
      audiences.watch(host, listener, (heard) => {
        listeners.add(heard)
        heard({ kind: 'snapshot', conversations: pending.map((entry) => ({ ...entry })) })
        return () => {
          listeners.delete(heard)
        }
      }),
    linkedChat: () => null,
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return {
    seam,
    setPending: (entries: SnapshotConversation[]) => {
      pending = entries
    },
    emit: (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    }
  }
}

function pendingEntry(
  externalId: string,
  paneKey: string,
  prompt: ConnectorPrompt
): SnapshotConversation {
  return {
    conversation: { source: 'lark', externalId },
    worktreeId: 'folder:test-multi-app',
    paneKey,
    agent: 'claude',
    working: true,
    prompt,
    turnId: FIXED_NOW,
    activeAt: FIXED_NOW
  }
}

function approvalPrompt(
  promptId: string,
  tool: string,
  raisedBy: 'conversation' | 'orca' = 'conversation',
  summary = `run ${tool}`
): ConnectorPrompt {
  return {
    promptId,
    kind: 'approval',
    tool,
    summary,
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'deny', label: 'Deny' }
    ],
    raisedBy
  }
}

const emptyJournal: ConnectorReplyJournal = {
  read: async () => [],
  readOwed: async () => [],
  fillOutcomes: async () => true,
  sent: async () => undefined
}

describe('Lark multi-app prompt replay', () => {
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

  async function createHarness(initialPending: SnapshotConversation[] = []) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-multi-app-replay-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_ALPHA,
      appSecret: CRED_ALPHA.appSecret,
      botOpenId: CRED_ALPHA.botOpenId!,
      botName: CRED_ALPHA.botName!
    })
    server.registerApp({
      appId: APP_BETA,
      appSecret: CRED_BETA.appSecret,
      botOpenId: CRED_BETA.botOpenId!,
      botName: CRED_BETA.botName!
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({ id: 'bot-alpha', name: 'Alpha', members: [] }),
      makeTestBot({ id: 'bot-beta', name: 'Beta', members: [] })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeReplaySeam()
    fake.setPending(initialPending)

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
      now: () => FIXED_NOW,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await service.connectApp(CRED_ALPHA)
    await server.waitForClient(APP_ALPHA)

    const sendOps = (chatId: string, needle: string) =>
      server.ops.filter(
        (op) => op.kind === 'send' && op.targetId === chatId && op.content?.includes(needle)
      )

    const replyOps = (rootMessageId: string, needle: string) =>
      server.ops.filter(
        (op) => op.kind === 'reply' && op.targetId === rootMessageId && op.content?.includes(needle)
      )

    return { server, service, stateStore, fake, sendOps, replyOps }
  }

  it('posts only one card when a second app connects while the first app card POST is in flight', async () => {
    const { service, server, fake, sendOps } = await createHarness()
    const alphaDm = larkConversationExternalId(APP_ALPHA, 'oc_dm_alpha_inflight')
    const betaDm = larkConversationExternalId(APP_BETA, 'oc_dm_beta_sentinel')
    const alphaPrompt = approvalPrompt('prompt_inflight_alpha', 'Bash')
    const betaPrompt = approvalPrompt('prompt_sentinel_beta', 'Edit')

    let releaseAlphaPost!: () => void
    const heldAlphaPost = new Promise<void>((resolve) => {
      releaseAlphaPost = resolve
    })
    const realSend = LarkRestClient.prototype.sendMessage
    const sendSpy = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        if (input.receiveId === 'oc_dm_alpha_inflight') {
          await heldAlphaPost
        }
        return realSend.call(this, input)
      })

    fake.setPending([
      pendingEntry(alphaDm, 'pane:alpha-inflight', alphaPrompt),
      pendingEntry(betaDm, 'pane:beta-sentinel', betaPrompt)
    ])
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: alphaDm },
      worktreeId: 'folder:test-multi-app',
      paneKey: 'pane:alpha-inflight',
      prompt: alphaPrompt
    })
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1))

    // App B connects while App A's card POST is still in flight; the rewatch replays both prompts.
    await service.connectApp(CRED_BETA)
    await server.waitForClient(APP_BETA)
    await vi.waitFor(() => expect(sendOps('oc_dm_beta_sentinel', 'Approve Edit')).toHaveLength(1))

    releaseAlphaPost()
    await vi.waitFor(() => expect(sendOps('oc_dm_alpha_inflight', 'Approve Bash')).toHaveLength(1))
    expect(
      sendSpy.mock.calls.filter(([input]) => input.receiveId === 'oc_dm_alpha_inflight')
    ).toHaveLength(1)
  })

  it('posts a Quibo-raised group masked note once and skips it on later app connections', async () => {
    const { service, server, stateStore, fake, sendOps, replyOps } = await createHarness()
    stateStore.upsertThread({
      appId: APP_ALPHA,
      threadId: 'omt_grp_alpha_mask',
      rootMessageId: 'om_grp_root_alpha_mask',
      chatId: 'oc_grp_alpha_mask',
      botId: 'bot-alpha',
      now: FIXED_NOW
    })
    const alphaGroup = larkConversationExternalId(APP_ALPHA, 'omt_grp_alpha_mask')
    const betaDm = larkConversationExternalId(APP_BETA, 'oc_dm_beta_after_mask')
    const maskedPrompt: ConnectorPrompt = {
      promptId: 'prompt_orca_group_mask',
      kind: 'approval',
      tool: 'Bash',
      summary: 'PRIVATE_SHELL_CMD',
      options: [{ id: 'allow', label: 'PRIVATE_OPTION' }],
      raisedBy: 'orca'
    }
    const betaPrompt = approvalPrompt('prompt_beta_after_mask', 'Write')

    fake.setPending([pendingEntry(alphaGroup, 'pane:alpha-group', maskedPrompt)])
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: alphaGroup },
      worktreeId: 'folder:test-multi-app',
      paneKey: 'pane:alpha-group',
      prompt: maskedPrompt
    })
    await vi.waitFor(() =>
      expect(replyOps('om_grp_root_alpha_mask', 'Needs attention in Quibo.')).toHaveLength(1)
    )

    // A second app connects while the Orca-raised group prompt is still pending.
    fake.setPending([
      pendingEntry(alphaGroup, 'pane:alpha-group', maskedPrompt),
      pendingEntry(betaDm, 'pane:beta-after-mask', betaPrompt)
    ])
    await service.connectApp(CRED_BETA)
    await server.waitForClient(APP_BETA)
    await vi.waitFor(() =>
      expect(sendOps('oc_dm_beta_after_mask', 'Approve Write')).toHaveLength(1)
    )

    expect(replyOps('om_grp_root_alpha_mask', 'Needs attention in Quibo.')).toHaveLength(1)
    expect(JSON.stringify(server.ops)).not.toMatch(/PRIVATE_SHELL_CMD|PRIVATE_OPTION/)

    // Answering the prompt clears the masked-note reservation without attempting to patch a card.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: alphaGroup },
      worktreeId: 'folder:test-multi-app',
      paneKey: 'pane:alpha-group',
      prompt: maskedPrompt,
      answered: true,
      answeredWith: 'Allow'
    })
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: alphaGroup },
      worktreeId: 'folder:test-multi-app',
      paneKey: 'pane:alpha-group',
      prompt: maskedPrompt
    })
    await vi.waitFor(() =>
      expect(replyOps('om_grp_root_alpha_mask', 'Needs attention in Quibo.')).toHaveLength(2)
    )
    expect(server.ops.filter((op) => op.kind === 'patch')).toHaveLength(0)
  })

  it('releases the reservation when POST fails so the next replay posts once', async () => {
    const { service, server, stateStore, fake, sendOps, replyOps } = await createHarness()
    stateStore.upsertThread({
      appId: APP_ALPHA,
      threadId: 'omt_grp_alpha_retry',
      rootMessageId: 'om_grp_root_alpha_retry',
      chatId: 'oc_grp_alpha_retry',
      botId: 'bot-alpha',
      now: FIXED_NOW
    })
    const alphaDm = larkConversationExternalId(APP_ALPHA, 'oc_dm_alpha_retry')
    const alphaGroup = larkConversationExternalId(APP_ALPHA, 'omt_grp_alpha_retry')
    const dmPrompt = approvalPrompt('prompt_dm_retry', 'Grep')
    const groupPrompt = approvalPrompt('prompt_grp_retry', 'Bash', 'orca')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sendSpy = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValueOnce(new Error('rate limited'))
      .mockRejectedValueOnce(new Error('rate limited'))
    const replySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockRejectedValueOnce(new Error('rate limited'))

    fake.setPending([
      pendingEntry(alphaDm, 'pane:alpha-dm-retry', dmPrompt),
      pendingEntry(alphaGroup, 'pane:alpha-grp-retry', groupPrompt)
    ])
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: alphaDm },
      worktreeId: 'folder:test-multi-app',
      paneKey: 'pane:alpha-dm-retry',
      prompt: dmPrompt
    })
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: alphaGroup },
      worktreeId: 'folder:test-multi-app',
      paneKey: 'pane:alpha-grp-retry',
      prompt: groupPrompt
    })

    // Wait for both failed deliveries (card + text fallback for DM, masked note for group) to unwind.
    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(2)
      expect(replySpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledTimes(3)
    })
    expect(sendOps('oc_dm_alpha_retry', 'Approve Grep')).toHaveLength(0)
    expect(replyOps('om_grp_root_alpha_retry', 'Needs attention in Quibo.')).toHaveLength(0)

    // Connecting App B replays the pending prompts; both now post once.
    await service.connectApp(CRED_BETA)
    await server.waitForClient(APP_BETA)
    await vi.waitFor(() => {
      expect(sendOps('oc_dm_alpha_retry', 'Approve Grep')).toHaveLength(1)
      expect(replyOps('om_grp_root_alpha_retry', 'Needs attention in Quibo.')).toHaveLength(1)
    })
  })

  it('replays an unseen pending prompt when a newly connected app comes online', async () => {
    const betaDm = larkConversationExternalId(APP_BETA, 'oc_dm_beta_unseen')
    const betaPrompt = approvalPrompt('prompt_beta_unseen', 'Read', 'orca')
    const { service, server, sendOps } = await createHarness([
      pendingEntry(betaDm, 'pane:beta-unseen', betaPrompt)
    ])

    // While only App A is connected, App B has no client so its prompt was not delivered or reserved.
    expect(service.getRestClient(APP_BETA)).toBeNull()
    expect(sendOps('oc_dm_beta_unseen', 'Approve Read')).toHaveLength(0)

    await service.connectApp(CRED_BETA)
    await server.waitForClient(APP_BETA)
    await vi.waitFor(() => expect(sendOps('oc_dm_beta_unseen', 'Approve Read')).toHaveLength(1))
  })
})
