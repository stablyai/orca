import { expect, onTestFinished } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { projectQueuedMessageCards } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { flushPendingModelChange } from '../../operations/structured-agent-session-target-selection'
import { buildLaunchOptionsPatch } from '../../../../runtime/agent-session/records/agent-session-record-options'
import type { AgentSessionChangeOrigin } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionUsageLimitWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'

export const RESET = NOW + 60_000
export const LIMITED = 'This chat is at its usage limit.'

export function reading(
  usedPercent: number,
  updatedAt: number,
  resetsAt = RESET
): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt, resetDescription: null },
    updatedAt,
    error: null,
    status: 'ok'
  }
}

export async function completeTurn(
  current: QueuedMessageTestRig,
  journal: Awaited<ReturnType<QueuedMessageTestRig['host']['conversation']>>['journal'],
  fence: () => number,
  id: string,
  at: number,
  turnId: string
) {
  await current.settleAccepted(id, turnId)
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId, ordinal: 0 },
    {
      kind: 'turn',
      turnId,
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: at,
      completedAt: at
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

export async function seedUsageLimitedChat(
  current: QueuedMessageTestRig,
  sessionId: string,
  {
    model,
    reset,
    endUnknown,
    window
  }: {
    /** null starts a real first turn before a model is saved. */
    model?: string | null
    reset: number | null
    endUnknown: boolean
    window?: AgentSessionUsageLimitWindow
  }
): Promise<void> {
  const journal = (await current.host.conversation(sessionId)).journal
  const cutFence = current.store.getRecord(sessionId)!.lease.runtimeFence
  let limitedUserItemId: string | undefined
  if (model !== undefined) {
    if (model !== null) {
      await current.store.replaceSessionOptions({
        sessionId,
        fence: cutFence,
        options: { ...current.store.getRecord(sessionId)!.options, model },
        now: NOW
      })
    }
    const initial = current.send(
      'first request',
      undefined,
      model === null ? {} : { carried: { model } }
    )
    expect(await initial.result).toMatchObject({ ok: true })
    await current.settleAccepted(initial.id, 'first-request')
    limitedUserItemId = agentJournalSubmissionKey(initial.id)
    await appendRunningTurn(journal, {
      fence: cutFence,
      name: 'usage-limited',
      userItemId: limitedUserItemId
    })
  }
  await appendUsageLimitedTurn(journal, {
    fence: cutFence,
    resetsAt: reset,
    endUnknown,
    window,
    ...(limitedUserItemId ? { userItemId: limitedUserItemId } : {})
  })
}

export async function flushModelDivider(
  current: QueuedMessageTestRig,
  sessionId: string,
  now: number
): Promise<void> {
  const { sessions } = current.host.collaboratorsForTests()
  await flushPendingModelChange(
    {
      sessions,
      deps: { store: current.store, now: () => now },
      clientDelivery: { subscribers: { publish: () => {} } }
    },
    sessionId,
    sessions.get(sessionId)!,
    current.store.getRecord(sessionId)!
  )
  expect(current.store.getRecord(sessionId)?.pendingModelChange).toBeUndefined()
}

export async function pickComposerModel(
  current: QueuedMessageTestRig,
  sessionId: string,
  model: string,
  now: number
): Promise<void> {
  await current.store.updateRecord(sessionId, {
    kind: 'pick-option',
    args: {
      sessionId,
      fence: current.store.getRecord(sessionId)!.lease.runtimeFence,
      key: 'model',
      value: model,
      models: undefined,
      now
    }
  })
  await current.host.usageLimitContinue.tick()
}

export async function switchUsageLimitedChatModel(
  current: QueuedMessageTestRig,
  sessionId: string,
  nextModel: string,
  now: number,
  origin: Omit<AgentSessionChangeOrigin, 'at'> = { via: 'settings' }
): Promise<void> {
  const record = current.store.getRecord(sessionId)!
  await current.store.replaceSessionOptions(
    await buildLaunchOptionsPatch(
      record,
      { ...record.options, model: nextModel },
      { now, by: { at: now, ...origin }, label: async (_agent, modelId) => modelId }
    )
  )
  await current.host.usageLimitContinue.tick()
}

type RigOptions = NonNullable<Parameters<typeof createQueuedMessageTestRig>[0]>

export async function relaunchedChat(
  reset: number | null = RESET,
  rigOptions: Pick<RigOptions, 'probeOwner'> & {
    hostDeps?: Required<Pick<NonNullable<RigOptions['hostDeps']>, 'resolveSwitchAccountHome'>>
  } = {}
) {
  let clock = NOW
  let enabled = true
  let homePath = join(tmpdir(), 'orca-usage-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-usage-fixture', 'b')
  const readingSource = { home: nextHome, provenance: 'fixture' }
  const settings = {}
  let limits: ProviderRateLimits | null = null
  const requested: unknown[] = []
  const accountHome = () => ({ variable: 'CODEX_HOME' as const, path: homePath })
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: (_provider, options) => {
        requested.push(options)
        return true
      }
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    acquiredAccountHome: accountHome,
    usageLimitAutoContinue: {
      isEnabled: () => enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    },
    hostDeps: {
      resolveSwitchAccountHome: async () => ({
        variable: 'CLAUDE_CONFIG_DIR',
        path: '/private-fixture/claude'
      })
    },
    ...rigOptions
  })
  onTestFinished(() => current.dispose())
  const { host, store } = current
  host.deps.launchAccountHome = async () => accountHome()
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const attach = (expectedFence: number) =>
    host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(expectedFence))
  const ready = () =>
    eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
  await ready()
  await store.setSessionTabVisibility(SESSION, true)
  const journal = (await host.conversation(SESSION)).journal
  const cutFence = fence()
  await appendUsageLimitedTurn(journal, { fence: cutFence, resetsAt: reset })

  const rest = () => {
    const { lifetime } = host.collaboratorsForTests()
    return host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
  }
  const relaunch = async () => {
    const previous = fence()
    await rest()
    expect(await attach(fence())).toMatchObject({ ok: true })
    await ready()
    expect(store.getRecord(SESSION)?.launchedAccount).toEqual({
      fence: fence(),
      accountHome: accountHome(),
      route: 'unknown'
    })
    expect(fence()).toBeGreaterThan(previous)
  }

  /** Moves the clock and the account's reading without a sweep. */
  const at = (offset: number, next: ProviderRateLimits | null) => {
    clock = NOW + offset
    limits = next
  }

  homePath = nextHome
  await relaunch()
  expect(await journal.reads.usageLimitCut()).toMatchObject({
    fence: cutFence,
    ...(reset === null ? {} : { resetsAt: reset })
  })

  return {
    current,
    fence,
    host,
    journal,
    relaunch,
    rest,
    requested,
    setEnabled: (next: boolean) => {
      enabled = next
    },
    at,
    pass: async (offset: number, next: ProviderRateLimits | null) => {
      at(offset, next)
      await host.usageLimitContinue.tick()
      return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
    }
  }
}

export type Relaunched = Awaited<ReturnType<typeof relaunchedChat>>

/** Accepts automatic continue's submission `id`, then completes its turn at `at`. */
export async function completeContinue(
  {
    current,
    journal,
    fence
  }: Pick<Awaited<ReturnType<typeof relaunchedChat>>, 'current' | 'journal' | 'fence'>,
  id: string,
  at: number
) {
  await current.settleAccepted(id, 'continued')
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'completed-continue', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'completed-continue',
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: at,
      completedAt: at
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

/** The queue the host publishes and the cards both clients draw from it. */
export async function publishedQueue(
  host: QueuedMessageTestRig['host'],
  sessionId: string = SESSION
) {
  const reply = await host.history({ sessionId, direction: 'tail' })
  if (!reply.ok) {
    throw new Error('history refused')
  }
  const { queuedMessages, queuePause, submissions, working } = reply.page
  const messages = queuedMessages ?? []
  const draw = (seen: readonly AgentSessionQueuedMessage[]) =>
    projectQueuedMessageCards(seen, submissions, {
      agentWorking: working === true,
      queuePaused: queuePause != null
    })
  const cards = draw(messages)
  // An older app ignores the limit's mark.
  const older = messages.map((message) => ({ ...message, limitHeld: undefined }))
  const shown = cards.map(({ messageId }) => messageId)
  return { messages, cards, shown, older, olderCards: draw(older) }
}

/** Queue mutations as any client sends them; a usage-limit refusal comes back as its message. */
export function queueActions({
  current,
  fence,
  host,
  journal
}: Pick<Relaunched, 'current' | 'fence' | 'host' | 'journal'>) {
  const envelope = (method: string, fields: Record<string, unknown> = {}) => ({
    ...current.envelope(fields, `agentSession.${method}`, hostTestOperationId()),
    expectedRuntimeFence: fence()
  })
  const outcome = async (
    result: Promise<{ ok: true } | { ok: false; refusal: { message: string } }>
  ) => {
    const settled = await result
    return settled.ok ? 'done' : settled.refusal.message
  }
  return {
    queue: async (
      text: string,
      {
        mail = false,
        origin,
        agent
      }: { mail?: boolean; origin?: AgentJournalMessageItem['origin']; agent?: 'claude' } = {}
    ) => {
      const messageId = hostTestOperationId()
      const from = { kind: 'agent' as const, senders: [], orchestration: null }
      await journal.queuedMessages.insert({
        messageId,
        body: {
          ...hostTestMessage(text),
          ...(mail ? { from } : {}),
          ...(origin ? { origin } : {})
        },
        unattended: mail || origin !== undefined,
        deliveryMode: 'queue',
        ...(agent ? { targetSelection: { agent } } : {})
      })
      return messageId
    },
    stop: () => host.mutations.cancel(QUEUED_RIG_CALLER, { envelope: envelope('cancel') }),
    send: (messageId: string) =>
      outcome(
        host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessageSend', { messageId }),
          messageId
        })
      ),
    sendAll: async () => {
      const { older, olderCards } = await publishedQueue(host)
      const messageIds = olderCards.map(({ messageId }) => messageId)
      const batch = { revision: older[0]!.batchRevision!, messageIds }
      return outcome(
        host.queued.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessagesSendAll', { batch }),
          batch
        })
      )
    },
    resume: () =>
      outcome(
        host.queued.queuedMessagesResume(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessagesResume')
        })
      )
  }
}

export function queuedGateActions(current: QueuedMessageTestRig, fence: () => number) {
  const envelope = (method: string, fields: Record<string, unknown> = {}) => ({
    ...current.envelope(fields, `agentSession.${method}`, hostTestOperationId()),
    expectedRuntimeFence: fence()
  })
  const outcome = async (
    result: Promise<{ ok: true } | { ok: false; refusal: { message: string } }>
  ) => {
    const settled = await result
    return settled.ok ? 'done' : settled.refusal.message
  }
  return {
    queue: async (text: string, { mail = false }: { mail?: boolean } = {}) => {
      const messageId = hostTestOperationId()
      const from = { kind: 'agent' as const, senders: [], orchestration: null }
      const journal = (await current.host.conversation(SESSION)).journal
      await journal.queuedMessages.insert({
        messageId,
        body: { ...hostTestMessage(text), ...(mail ? { from } : {}) },
        unattended: mail,
        deliveryMode: 'queue'
      })
      return messageId
    },
    send: (messageId: string) =>
      outcome(
        current.host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessageSend', { messageId }),
          messageId
        })
      ),
    sendAll: async () => {
      const { older, olderCards } = await publishedQueue(current.host)
      const messageIds = olderCards.map(({ messageId }) => messageId)
      const batch = { revision: older[0]!.batchRevision!, messageIds }
      return outcome(
        current.host.queued.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessagesSendAll', { batch }),
          batch
        })
      )
    },
    resume: () =>
      outcome(
        current.host.queued.queuedMessagesResume(QUEUED_RIG_CALLER, {
          envelope: envelope('queuedMessagesResume')
        })
      )
  }
}
