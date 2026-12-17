import { describe, expect, it, vi } from 'vitest'
import { BOTS_RESULTS_TO_OWNER_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '../../../shared/google/google-connect-types'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationBotResultsTo } from '../../../shared/automation-bot-target'
import type { WebhookSummary } from '../../../shared/rpc-contract/webhooks-params'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionAttachResult,
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionMutationResult,
  AgentSessionSubscribeEvent
} from '../../../shared/agent-session/agent-session-wire'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import type { RpcContext } from './core'
import { AUTOMATION_METHODS } from './methods/automations/automations'
import { WEBHOOK_METHODS } from './methods/webhooks'
import {
  PROJECTED_OWNER_RESULTS_TO,
  projectOwnerResultsAttach,
  projectOwnerResultsEvent,
  projectOwnerResultsHistory,
  projectOwnerResultsItem
} from './owner-results-for-client'

// Exact v1.4.312 implementations of botResultsPlace / missingBotResultsPlace / withBotResultsPlace.
function botResultsPlaceV14312(resultsTo: unknown): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirrors v1.4.312 runtime check on untrusted wire value.
  const value = resultsTo as { label?: string; channel?: string; linearIssue?: string }
  return value.label ?? ('channel' in value ? (value.channel ?? '') : (value.linearIssue ?? ''))
}

function missingBotResultsPlaceV14312(resultsTo: unknown): 'channel' | 'linear' | null {
  if (typeof resultsTo !== 'object' || resultsTo === null) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirrors v1.4.312 runtime check on projected object.
  const value = resultsTo as { channel?: string; linearIssue?: string }
  if ('channel' in value) {
    return value.channel?.trim() ? null : 'channel'
  }
  return value.linearIssue?.trim() ? null : 'linear'
}

function withBotResultsPlaceV14312(resultsTo: unknown, place: string): unknown {
  if (place === botResultsPlaceV14312(resultsTo)) {
    return resultsTo
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirrors v1.4.312 editor helper on object resultsTo.
  return 'channel' in (resultsTo as object) ? { channel: place } : { linearIssue: place }
}

const OLD_CLIENT: Pick<RpcContext, 'clientKind' | 'clientCapabilities'> = {
  clientKind: 'runtime',
  clientCapabilities: [GOOGLE_TRIGGERS_RUNTIME_CAPABILITY]
}

const NEW_CLIENT: Pick<RpcContext, 'clientKind' | 'clientCapabilities'> = {
  clientKind: 'runtime',
  clientCapabilities: [GOOGLE_TRIGGERS_RUNTIME_CAPABILITY, BOTS_RESULTS_TO_OWNER_CAPABILITY]
}

const IN_PROCESS: Pick<RpcContext, 'clientKind' | 'clientCapabilities'> = {}

const CURSOR = { epoch: 'epoch-1', sequence: 1 } as const

function makeAutomation(resultsTo: AutomationBotResultsTo): Automation {
  return {
    id: 'auto-owner-1',
    name: 'Morning brief',
    prompt: 'Summarize overnight updates',
    precheck: null,
    agentId: 'claude',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000,
    enabled: true,
    nextRunAt: 1_700_000_000_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    bot: { botId: 'bot-1', runsIn: 'new', resultsTo }
  }
}

function makeWebhook(resultsTo: AutomationBotResultsTo): WebhookSummary {
  return {
    hookId: 'wh_owner_1',
    botId: 'bot-1',
    automationId: 'auto-owner-1',
    state: 'live',
    url: 'https://connector.orca.dev/hooks/wh_owner_1',
    adapter: null,
    lastCall: null,
    pendingCalls: 0,
    keyGeneration: 1,
    previousKeyExpiresAt: null,
    automationName: 'Alert hook',
    deletesAutomation: true,
    filters: {},
    resultsTo,
    host: 'online'
  }
}

function makeSavedItem(resultsTo: AutomationBotResultsTo): AgentJournalRenderItem {
  return {
    itemId: 'item-saved-1',
    revision: 1,
    sequence: 1,
    observedAt: 1_700_000_000_000,
    body: {
      kind: 'automation-saved',
      change: 'created',
      automation: {
        id: 'auto-owner-1',
        name: 'Morning brief',
        enabled: true,
        nextRunAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        dtstart: 1_700_000_000_000,
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        workspaceId: null,
        bot: { botId: 'bot-1' }
      },
      resultsTo
    }
  }
}

function makePage(items: AgentJournalRenderItem[]): AgentSessionHistoryPage {
  return {
    sessionId: 'sess-1',
    epoch: 'epoch-1',
    direction: 'tail',
    items,
    submissions: [],
    removedItemIds: [],
    window: { oldest: CURSOR, newest: CURSOR, nextCursor: CURSOR },
    hasOlder: false,
    hasNewer: false
  }
}

function findMethod<T extends { name: string }>(methods: readonly T[], name: string): T {
  const method = methods.find((entry) => entry.name === name)
  if (!method) {
    throw new Error(`missing method ${name}`)
  }
  return method
}

async function callHandler<TResult>(
  method: { handler: (params: never, ctx: RpcContext) => unknown },
  params: unknown,
  ctx: Record<string, unknown>
): Promise<TResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test harness invoking real RPC handler with minimal runtime stub.
  return (await method.handler(params as never, ctx as unknown as RpcContext)) as TResult
}

describe('host-side resultsTo owner projection for older clients', () => {
  it('projects automation.list and automation.show for old clients (even with google triggers) and keeps owner for new clients', async () => {
    const ownerAuto = makeAutomation('owner')
    const chatAuto = makeAutomation('chat')
    const runtime = {
      listAutomationsForScope: vi.fn(() => ({ automations: [ownerAuto, chatAuto] })),
      showAutomation: vi.fn(() => ownerAuto),
      automationOwnerPrecondition: vi.fn(() => null),
      listAutomationRuns: vi.fn(() => []),
      bots: { list: () => [] }
    }
    const listMethod = findMethod(AUTOMATION_METHODS, 'automation.list')
    const showMethod = findMethod(AUTOMATION_METHODS, 'automation.show')

    const oldList = await callHandler<{ automations: Automation[] }>(
      listMethod,
      {},
      { runtime, ...OLD_CLIENT }
    )
    expect(oldList.automations[0]?.bot?.resultsTo).toEqual(PROJECTED_OWNER_RESULTS_TO)
    expect(oldList.automations[1]?.bot?.resultsTo).toBe('chat')
    expect(botResultsPlaceV14312(oldList.automations[0]?.bot?.resultsTo)).toBe('your DM')
    expect(missingBotResultsPlaceV14312(oldList.automations[0]?.bot?.resultsTo)).toBeNull()

    const oldShow = await callHandler<{ automation: Automation }>(
      showMethod,
      { id: ownerAuto.id },
      { runtime, ...OLD_CLIENT }
    )
    expect(oldShow.automation.bot?.resultsTo).toEqual(PROJECTED_OWNER_RESULTS_TO)
    expect(botResultsPlaceV14312(oldShow.automation.bot?.resultsTo)).toBe('your DM')

    const newList = await callHandler<{ automations: Automation[] }>(
      listMethod,
      {},
      { runtime, ...NEW_CLIENT }
    )
    expect(newList.automations[0]?.bot?.resultsTo).toBe('owner')
    expect(() => botResultsPlaceV14312(newList.automations[0]?.bot?.resultsTo)).toThrow(TypeError)

    const inProcessShow = await callHandler<{ automation: Automation }>(
      showMethod,
      { id: ownerAuto.id },
      { runtime, ...IN_PROCESS }
    )
    expect(inProcessShow.automation.bot?.resultsTo).toBe('owner')
  })

  it('restores owner on automation.update when an old client echoes the projected target, without blocking intentional edits', async () => {
    const ownerAuto = makeAutomation('owner')
    const updateAutomation = vi.fn(
      async (_id: string, updates: { bot?: { resultsTo: AutomationBotResultsTo } }) =>
        makeAutomation(updates.bot?.resultsTo ?? 'owner')
    )
    const runtime = {
      showAutomation: vi.fn(() => ownerAuto),
      updateAutomation,
      automationOwnerPrecondition: vi.fn(() => null),
      bots: { list: () => [] }
    }
    const updateMethod = findMethod(AUTOMATION_METHODS, 'automation.update')

    // Simulate v1.4.312 editor trimming unchanged projected target while editing runsIn.
    const echoed = withBotResultsPlaceV14312(
      PROJECTED_OWNER_RESULTS_TO,
      botResultsPlaceV14312(PROJECTED_OWNER_RESULTS_TO).trim()
    )

    const saved = await callHandler<{ automation: Automation }>(
      updateMethod,
      {
        id: ownerAuto.id,
        updates: { bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: echoed } }
      },
      { runtime, ...OLD_CLIENT }
    )
    expect(updateAutomation).toHaveBeenLastCalledWith(
      ownerAuto.id,
      { bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'owner' } },
      expect.anything()
    )
    expect(saved.automation.bot?.resultsTo).toEqual(PROJECTED_OWNER_RESULTS_TO)

    // An intentional change to a real channel updates normally.
    const editedChannel = withBotResultsPlaceV14312(PROJECTED_OWNER_RESULTS_TO, '#alerts')
    await callHandler<{ automation: Automation }>(
      updateMethod,
      {
        id: ownerAuto.id,
        updates: { bot: { botId: 'bot-1', runsIn: 'new', resultsTo: editedChannel } }
      },
      { runtime, ...OLD_CLIENT }
    )
    expect(updateAutomation).toHaveBeenLastCalledWith(
      ownerAuto.id,
      { bot: { botId: 'bot-1', runsIn: 'new', resultsTo: { channel: '#alerts' } } },
      expect.anything()
    )
  })

  it('projects webhooks.list and webhooks.card for old clients and preserves owner for new clients', async () => {
    const hook = makeWebhook('owner')
    const runtime = {
      getWebhooks: () => ({
        list: vi.fn(async () => [hook, makeWebhook('chat')]),
        card: vi.fn(async () => hook)
      })
    }
    const listMethod = findMethod(WEBHOOK_METHODS, 'webhooks.list')
    const cardMethod = findMethod(WEBHOOK_METHODS, 'webhooks.card')

    const oldList = await callHandler<{ hooks: WebhookSummary[] }>(
      listMethod,
      { botId: 'bot-1' },
      { runtime, ...OLD_CLIENT }
    )
    expect(oldList.hooks[0]?.resultsTo).toEqual(PROJECTED_OWNER_RESULTS_TO)
    expect(oldList.hooks[1]?.resultsTo).toBe('chat')
    expect(botResultsPlaceV14312(oldList.hooks[0]?.resultsTo)).toBe('your DM')

    const oldCard = await callHandler<WebhookSummary>(
      cardMethod,
      { hookId: hook.hookId },
      { runtime, ...OLD_CLIENT }
    )
    expect(oldCard.resultsTo).toEqual(PROJECTED_OWNER_RESULTS_TO)
    expect(botResultsPlaceV14312(oldCard.resultsTo)).toBe('your DM')

    const newList = await callHandler<{ hooks: WebhookSummary[] }>(
      listMethod,
      { botId: 'bot-1' },
      { runtime, ...NEW_CLIENT }
    )
    expect(newList.hooks[0]?.resultsTo).toBe('owner')

    const newCard = await callHandler<WebhookSummary>(
      cardMethod,
      { hookId: hook.hookId },
      { runtime, ...NEW_CLIENT }
    )
    expect(newCard.resultsTo).toBe('owner')
  })

  it('projects automation-saved journal items on subscribe, history, attach, and item reads for old clients', () => {
    const item = makeSavedItem('owner')
    const page = makePage([item, makeSavedItem('chat')])
    const history: AgentSessionHistoryResult = { ok: true, page }
    const snapshot: AgentSessionSubscribeEvent = {
      type: 'snapshot',
      sessionId: 'sess-1',
      page,
      fence: 1
    }
    const batch: AgentSessionSubscribeEvent = {
      type: 'batch',
      sessionId: 'sess-1',
      batch: {
        cursor: CURSOR,
        items: [item],
        submissions: [],
        removedItemIds: []
      }
    }
    const attach: AgentSessionMutationResult<AgentSessionAttachResult> = {
      ok: true,
      replayed: false,
      fence: 1,
      cursor: CURSOR,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only page is read by projectOwnerResultsAttach.
      value: { page } as AgentSessionAttachResult
    }

    const oldHistory = projectOwnerResultsHistory(history, OLD_CLIENT)
    const oldHistoryBody = oldHistory.page.items[0]?.body
    expect(oldHistoryBody?.kind === 'automation-saved' && oldHistoryBody.resultsTo).toEqual(
      PROJECTED_OWNER_RESULTS_TO
    )
    expect(
      botResultsPlaceV14312(
        oldHistoryBody?.kind === 'automation-saved' ? oldHistoryBody.resultsTo : ''
      )
    ).toBe('your DM')
    const untouchedBody = oldHistory.page.items[1]?.body
    expect(untouchedBody?.kind === 'automation-saved' && untouchedBody.resultsTo).toBe('chat')

    const oldSnapshot = projectOwnerResultsEvent(snapshot, OLD_CLIENT)
    expect(
      oldSnapshot.type === 'snapshot' &&
        oldSnapshot.page.items[0]?.body.kind === 'automation-saved' &&
        oldSnapshot.page.items[0].body.resultsTo
    ).toEqual(PROJECTED_OWNER_RESULTS_TO)

    const oldBatch = projectOwnerResultsEvent(batch, OLD_CLIENT)
    expect(
      oldBatch.type === 'batch' &&
        oldBatch.batch.items[0]?.body.kind === 'automation-saved' &&
        oldBatch.batch.items[0].body.resultsTo
    ).toEqual(PROJECTED_OWNER_RESULTS_TO)

    const oldAttach = projectOwnerResultsAttach(attach, OLD_CLIENT)
    expect(
      oldAttach.ok &&
        oldAttach.value.page.items[0]?.body.kind === 'automation-saved' &&
        oldAttach.value.page.items[0].body.resultsTo
    ).toEqual(PROJECTED_OWNER_RESULTS_TO)

    const oldItem = projectOwnerResultsItem(item, OLD_CLIENT)
    expect(oldItem.body.kind === 'automation-saved' && oldItem.body.resultsTo).toEqual(
      PROJECTED_OWNER_RESULTS_TO
    )

    // New clients and in-process callers receive canonical 'owner' unchanged.
    expect(projectOwnerResultsHistory(history, NEW_CLIENT)).toBe(history)
    expect(projectOwnerResultsEvent(batch, NEW_CLIENT)).toBe(batch)
    expect(projectOwnerResultsItem(item, IN_PROCESS)).toBe(item)
  })

  it('advertises BOTS_RESULTS_TO_OWNER_CAPABILITY on current desktop, remote, and web clients', () => {
    expect(DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES).toContain(BOTS_RESULTS_TO_OWNER_CAPABILITY)
    expect(remoteRuntimeClientCapabilities()).toContain(BOTS_RESULTS_TO_OWNER_CAPABILITY)
    expect(WEB_RUNTIME_CLIENT_CAPABILITIES).toContain(BOTS_RESULTS_TO_OWNER_CAPABILITY)
  })
})
