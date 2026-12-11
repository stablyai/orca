import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { botItemEventId } from '../../../../shared/bots/bot-items'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../../../runtime/rpc/methods/bots'
import { BOT_ITEMS_OWNER_METHODS } from '../../../runtime/rpc/methods/bots-items-owner-methods'
import { pluginRuntimeRpc } from '../../runtime/plugin-runtime-rpc'
import { executePluginHostCall } from './plugin-host-methods'
import { pluginHostCallRevoked, type PluginHostCallScope } from './plugin-host-call-scope'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginAuditEntry } from '../../logging/plugin-audit-log'

const CHAT_ID = '11111111-1111-4111-8111-111111111111'
const BOT = makeTestBot({
  id: 'bot-board',
  name: 'DecisionBot',
  folderWorkspaceId: 'decision-home',
  chatSessionId: CHAT_ID
})
const AGENT = { kind: 'bot', botId: BOT.id, chatId: CHAT_ID } as const

type PluginHarness = {
  items: BotItemsStore
  mail: OrchestrationDb
  notified: string[]
  auditEntries: PluginAuditEntry[]
  services: PluginHostServices
  createNeedsYouItem: () => { uid: string; number: number; questionEventId: string }
  dispose: () => void
}

const harnesses: PluginHarness[] = []
afterEach(() => {
  setStructuredAgentSessionHost(null)
  harnesses.splice(0).forEach((entry) => entry.dispose())
})

function createPluginHarness(options?: { botShareScope?: boolean }): PluginHarness {
  const items = BotItemsStore.open(':memory:')
  const mail = new OrchestrationDb(':memory:')
  const notified: string[] = []
  const auditEntries: PluginAuditEntry[] = []
  const chats = new Map([
    [
      CHAT_ID,
      agentSessionConversationView(
        agentSessionRecordFixture({
          sessionId: CHAT_ID,
          location: { workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
        })
      )
    ]
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read-side chat lookup is used by sendBotItemMail.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: (id: string) => chats.get(id) ?? null,
        listConversations: () => [...chats.values()],
        isSessionTabRetired: () => false
      }
    }
  } as unknown as StructuredAgentSessionHost)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests bots.answerItem end-to-end against real BotItemsStore, RpcDispatcher, and executePluginHostCall.
  const runtime = {
    getRuntimeId: () => 'rt-plugin-bot-answer-test',
    getOrchestrationDb: () => mail,
    getExistingOrchestrationDb: () => mail,
    ensureStructuredAgentSessionHost: async () => {},
    publishStructuredAgentSessionTab: async () => {},
    getWebhooks: () => null,
    getUIState: () => ({}),
    getConnectorCloud: () => null,
    servesWithoutWindow: () => false,
    listAutomations: () => [],
    listAutomationsForScope: () => ({ automations: [] }),
    listAutomationRunsByAutomation: () => [],
    chatTabPersonOf: () => 'owner',
    notifyMessageArrived: (to: string) => {
      notified.push(to)
    },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    bots: {
      list: () => [BOT],
      listing: () => ({ bots: [BOT], botsEnabled: true }),
      assertEnabled: () => {}
    },
    botItems: {
      store: () => items,
      openedStore: () => items,
      opened: () => items,
      needsYouCounts: async () => null,
      views: async (records: readonly ReturnType<BotItemsStore['get']>[]) =>
        records.filter(Boolean).map((record) => ({
          uid: record!.uid,
          number: record!.number,
          owner: { botId: record!.ownerBotId, name: BOT.name },
          title: record!.title,
          description: record!.description,
          doneMeans: record!.doneMeans,
          status: record!.status,
          chat: { id: record!.chatId, kind: 'home', title: null },
          madeBy: null,
          question: null,
          closeNote: record!.closeNote,
          wait: null,
          links: [],
          version: record!.version,
          lastEventId: botItemEventId(record!.lastEventId),
          othersLastEventId: botItemEventId(record!.lastEventId),
          snoozedUntil: record!.snoozedUntil,
          lastActivityAt: record!.lastActivityAt,
          createdAt: record!.createdAt,
          updatedAt: record!.updatedAt,
          closedAt: record!.closedAt
        })),
      changed: () => {},
      sendOwedMail: async () => {
        const { mails } = items.owedMail(0)
        for (const owed of mails) {
          const { sendBotItemMail } = await import('../../../runtime/rpc/methods/bots-items-mail')
          if (await sendBotItemMail(runtime, owed)) {
            items.markMailSent(owed.changes.map(({ event }) => event.id))
          }
        }
      }
    }
  } as unknown as OrcaRuntimeService

  const methods = [
    ...BOT_METHODS.filter((method) => method.name === 'bots.list'),
    ...BOT_ITEMS_OWNER_METHODS
  ]
  const runtimeRpc = options?.botShareScope
    ? async (method: string, params: unknown) => {
        const dispatcher = new RpcDispatcher({
          runtime,
          methods,
          callerScope: { kind: 'bot-share', botId: BOT.id, accountId: 'acct-teammate' }
        })
        const res = await dispatcher.dispatch({ id: 'r1', authToken: 't', method, params })
        if (!res.ok) {
          throw Object.assign(new Error(res.error.message), { code: res.error.code })
        }
        return res.result
      }
    : pluginRuntimeRpc(runtime, methods)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.answerItem only reads runtimeRpc from services.
  const services = { runtimeRpc } as unknown as PluginHostServices

  const harness: PluginHarness = {
    items,
    mail,
    notified,
    auditEntries,
    services,
    createNeedsYouItem: () => {
      const { uid } = items.add(
        {
          ownerBotId: BOT.id,
          chatId: CHAT_ID,
          source: { kind: 'home', title: null },
          title: 'Pick rollout strategy',
          status: 'working',
          links: []
        },
        AGENT
      )
      items.set(
        uid,
        {
          status: 'needs_you',
          ask: {
            questions: [
              {
                prompt: 'Which rollout?',
                options: [{ label: 'Canary' }, { label: 'All at once' }]
              }
            ]
          }
        },
        AGENT
      )
      const setupMails = items.owedMail(0).mails
      items.markMailSent(setupMails.flatMap((m) => m.changes.map(({ event }) => event.id)))
      const record = items.get(uid)!
      return {
        uid,
        number: record.number,
        questionEventId: botItemEventId(record.questionEvent!)
      }
    },
    dispose: () => {
      items.dispose()
      mail.close()
    }
  }
  harnesses.push(harness)
  return harness
}

describe('plugin host API bots.answerItem', () => {
  it('answers an open Needs you item for an authorized worker plugin, audits the mutation, and replays idempotently', async () => {
    const h = createPluginHarness()
    const created = h.createNeedsYouItem()
    const audit = {
      record: async (entry: PluginAuditEntry) => {
        h.auditEntries.push(entry)
      }
    }

    const first = await executePluginHostCall({
      pluginId: 'acme.decision-board',
      method: 'bots.answerItem',
      params: {
        bot: 'decisionbot',
        item: String(created.number),
        questionEventId: created.questionEventId,
        replies: ['Canary'],
        idempotencyKey: 'tap-1'
      },
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit
    })

    expect(first).toEqual({
      ok: true,
      value: {
        itemUid: created.uid,
        itemNumber: created.number,
        status: 'working',
        eventId: expect.stringMatching(/^e\d+$/),
        replayed: false
      }
    })
    expect(h.items.get(created.uid)?.status).toBe('working')
    expect(h.notified).toEqual([`orca_session_id:${CHAT_ID}`])
    expect(h.auditEntries.map((entry) => [entry.actor, entry.method, entry.outcome])).toEqual([
      ['plugin:acme.decision-board', 'bots.answerItem', 'attempt'],
      ['plugin:acme.decision-board', 'bots.answerItem', 'ok']
    ])

    // Retrying with the same key returns the recorded answer cleanly.
    const retry = await executePluginHostCall({
      pluginId: 'acme.decision-board',
      method: 'bots.answerItem',
      params: {
        bot: BOT.id,
        item: created.uid,
        questionEventId: created.questionEventId,
        replies: ['Canary'],
        idempotencyKey: 'tap-1'
      },
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit
    })
    expect(retry).toEqual({
      ok: true,
      value: {
        itemUid: created.uid,
        itemNumber: created.number,
        status: 'working',
        eventId: first.ok ? (first.value as { eventId: string }).eventId : '',
        replayed: true
      }
    })
    expect(h.notified).toHaveLength(1)

    // Another plugin reusing the same raw key does not collide (idempotency keys are scoped per plugin);
    // since the item is already working, it receives conflict.
    const otherPlugin = await executePluginHostCall({
      pluginId: 'other.board',
      method: 'bots.answerItem',
      params: {
        bot: BOT.id,
        item: created.uid,
        questionEventId: created.questionEventId,
        replies: ['Canary'],
        idempotencyKey: 'tap-1'
      },
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit
    })
    expect(otherPlugin).toMatchObject({ ok: false, code: 'conflict' })
  })

  it('refuses plugins without bots:answer capability, non-worker surfaces, revoked plugins, and bot-share scopes', async () => {
    const h = createPluginHarness()
    const created = h.createNeedsYouItem()
    const audit = {
      record: async (entry: PluginAuditEntry) => {
        h.auditEntries.push(entry)
      }
    }
    const params = {
      bot: BOT.id,
      item: created.uid,
      questionEventId: created.questionEventId,
      replies: ['Canary']
    }

    // 1. Missing capability.
    const deniedCap = await executePluginHostCall({
      pluginId: 'acme.unprivileged',
      method: 'bots.answerItem',
      params,
      surface: 'worker',
      grantedCapabilities: ['workspace:read'],
      services: h.services,
      audit
    })
    expect(deniedCap).toMatchObject({ ok: false, code: 'capability_denied' })

    // 2. Non-worker surface (panel).
    const deniedSurface = await executePluginHostCall({
      pluginId: 'acme.panel',
      method: 'bots.answerItem',
      params,
      surface: 'panel',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit
    })
    expect(deniedSurface).toMatchObject({ ok: false, code: 'not_permitted' })

    // 3. Revoked plugin approval.
    const revokedScope: PluginHostCallScope = {
      assertActive: () => {
        throw pluginHostCallRevoked()
      }
    }
    const revoked = await executePluginHostCall({
      pluginId: 'acme.revoked',
      method: 'bots.answerItem',
      params,
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit,
      scope: revokedScope
    })
    expect(revoked).toMatchObject({ ok: false, code: 'consent_required' })

    // 4. Unprivileged bot-share caller scope cannot forge owner answers.
    const shareHarness = createPluginHarness({ botShareScope: true })
    const shareItem = shareHarness.createNeedsYouItem()
    const forged = await executePluginHostCall({
      pluginId: 'acme.decision-board',
      method: 'bots.answerItem',
      params: {
        bot: BOT.id,
        item: shareItem.uid,
        questionEventId: shareItem.questionEventId,
        replies: ['Canary']
      },
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: shareHarness.services,
      audit
    })
    expect(forged.ok).toBe(false)
    expect(shareHarness.items.get(shareItem.uid)?.status).toBe('needs_you')
    expect(h.items.get(created.uid)?.status).toBe('needs_you')
  })

  it('keeps namespaced idempotency keys within the 256-char RPC limit for max-length plugin ids and keys', async () => {
    const h = createPluginHarness()
    const created = h.createNeedsYouItem()
    const audit = {
      record: async (entry: PluginAuditEntry) => {
        h.auditEntries.push(entry)
      }
    }
    const maxPluginId = `${'a'.repeat(64)}.${'b'.repeat(64)}`
    const otherMaxPluginId = `${'a'.repeat(64)}.${'c'.repeat(64)}`
    const maxKey = 'k'.repeat(128)
    expect(maxPluginId).toHaveLength(129)
    expect(maxKey).toHaveLength(128)

    const first = await executePluginHostCall({
      pluginId: maxPluginId,
      method: 'bots.answerItem',
      params: {
        bot: BOT.id,
        item: created.uid,
        questionEventId: created.questionEventId,
        replies: ['Canary'],
        idempotencyKey: maxKey
      },
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit
    })
    expect(first).toMatchObject({ ok: true, value: { replayed: false, status: 'working' } })

    const commentEvent = h.items
      .events(created.uid, 0, 20)
      .find((entry) => entry.kind === 'commented' && entry.actor.kind === 'owner')!
    const storedKey = commentEvent.data.requestId
    expect(typeof storedKey).toBe('string')
    expect((storedKey as string).length).toBeLessThanOrEqual(256)

    // Same max-length plugin + key replays cleanly.
    const retry = await executePluginHostCall({
      pluginId: maxPluginId,
      method: 'bots.answerItem',
      params: {
        bot: BOT.id,
        item: created.uid,
        questionEventId: created.questionEventId,
        replies: ['Canary'],
        idempotencyKey: maxKey
      },
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit
    })
    expect(retry).toMatchObject({ ok: true, value: { replayed: true } })

    // Distinct max-length plugin with the exact same key does not collide.
    const otherPlugin = await executePluginHostCall({
      pluginId: otherMaxPluginId,
      method: 'bots.answerItem',
      params: {
        bot: BOT.id,
        item: created.uid,
        questionEventId: created.questionEventId,
        replies: ['Canary'],
        idempotencyKey: maxKey
      },
      surface: 'worker',
      grantedCapabilities: ['bots:answer'],
      services: h.services,
      audit
    })
    expect(otherPlugin).toMatchObject({ ok: false, code: 'conflict' })
  })
})
