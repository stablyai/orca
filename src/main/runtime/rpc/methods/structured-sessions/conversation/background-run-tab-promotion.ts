import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { defaultAgentChatLabel } from '#shared/agent-session/conversation-naming/agent-session-chat-label'
import {
  refuse,
  type AgentSessionWireRefusal
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { isBotBackgroundRun } from '../../../../../bots/automations/bot-background-run-records'
import { callerTabPerson } from '../../../../../bots/team-share/teammate-rules'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionReveal } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import type { RpcContext } from '../../../core'

type PromotionOpState = 'pending' | 'promoted'

const MAX_TRACKED_PROMOTION_OPS = 512
const promotionOpsByRuntime = new WeakMap<RpcContext['runtime'], Map<string, PromotionOpState>>()

function promotionOpKey(sessionId: string, clientOperationId: string): string {
  return `${sessionId}\0${clientOperationId}`
}

function readPromotionOpState(
  runtime: RpcContext['runtime'],
  key: string
): PromotionOpState | undefined {
  return promotionOpsByRuntime.get(runtime)?.get(key)
}

function writePromotionOpState(
  runtime: RpcContext['runtime'],
  key: string,
  state: PromotionOpState
): void {
  let ops = promotionOpsByRuntime.get(runtime)
  if (!ops) {
    ops = new Map()
    promotionOpsByRuntime.set(runtime, ops)
  }
  ops.delete(key)
  ops.set(key, state)
  if (ops.size > MAX_TRACKED_PROMOTION_OPS) {
    const oldest = ops.keys().next().value
    if (oldest !== undefined) {
      ops.delete(oldest)
    }
  }
}

function markSessionPromoted(
  runtime: RpcContext['runtime'],
  sessionId: string,
  opKey: string
): void {
  const ops = promotionOpsByRuntime.get(runtime)
  if (ops) {
    const prefix = `${sessionId}\0`
    for (const [key, state] of ops) {
      if (state === 'pending' && key.startsWith(prefix)) {
        ops.set(key, 'promoted')
      }
    }
  }
  writePromotionOpState(runtime, opKey, 'promoted')
}

function isSessionTabAbsent(
  runtime: RpcContext['runtime'],
  host: Pick<StructuredAgentSessionHost, 'tabs'>,
  record: AgentSessionConversationView
): boolean {
  if (
    host.tabs.getSessionTabId(record.sessionId) !== null ||
    host.tabs.isSessionTabVisible?.(record.sessionId) === true
  ) {
    return false
  }
  return (
    runtime.parts.chats.hasPublishedStructuredAgentSessionTab?.(
      record.location.workspaceId,
      record.sessionId
    ) !== true
  )
}

function isOwnerDurableTabConfirmed(
  runtime: RpcContext['runtime'],
  host: Pick<StructuredAgentSessionHost, 'tabs'>,
  record: AgentSessionConversationView
): boolean {
  return (
    host.tabs.getSessionTabId(record.sessionId) !== null &&
    host.tabs.isSessionTabVisible?.(record.sessionId) !== false &&
    runtime.parts.chats.hasPublishedStructuredAgentSessionTab?.(
      record.location.workspaceId,
      record.sessionId
    ) !== false
  )
}

function needsTabForCaller(
  runtime: RpcContext['runtime'],
  host: Pick<StructuredAgentSessionHost, 'tabs'>,
  record: AgentSessionConversationView,
  person: ReturnType<typeof callerTabPerson>
): boolean {
  return person === 'owner'
    ? !isOwnerDurableTabConfirmed(runtime, host, record)
    : isSessionTabAbsent(runtime, host, record)
}

function isTablessBotBackgroundRun(
  runtime: RpcContext['runtime'],
  host: Pick<StructuredAgentSessionHost, 'tabs'>,
  record: AgentSessionConversationView
): boolean {
  const lookAround = runtime.parts.bots?.lookAround
  if (!lookAround || !isBotBackgroundRun(lookAround, record)) {
    return false
  }
  return isSessionTabAbsent(runtime, host, record)
}

function isBotBackgroundRunNeedingTab(
  runtime: RpcContext['runtime'],
  host: Pick<StructuredAgentSessionHost, 'tabs'>,
  record: AgentSessionConversationView,
  person: ReturnType<typeof callerTabPerson>
): boolean {
  const lookAround = runtime.parts.bots?.lookAround
  if (!lookAround || !isBotBackgroundRun(lookAround, record)) {
    return false
  }
  return needsTabForCaller(runtime, host, record, person)
}

async function persistTabPromotionPending(
  host: StructuredAgentSessionHost,
  sessionId: string,
  pending: boolean
): Promise<void> {
  try {
    await host.deps.store.setTabPromotionPending?.(sessionId, pending)
  } catch (error) {
    host.deps.logger.warn('persisting background run tab promotion state failed', {
      scope: 'background-run-tab-promote-pending',
      sessionId,
      pending,
      error
    })
  }
}

/** Capture tabless background-run eligibility before commands such as `/clear` strip automatic names. */
export function captureTablessBackgroundRunPromotionEligibility(
  context: RpcContext,
  host: StructuredAgentSessionHost,
  sessionId: string
): boolean {
  if (!isPersonRpcCaller(context) || context.orchestrationCaller !== undefined) {
    return false
  }
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return false
  }
  const person = callerTabPerson(context.callerScope)
  if (record.tabPromotionPending === true) {
    return needsTabForCaller(context.runtime, host, record, person)
  }
  return isBotBackgroundRunNeedingTab(context.runtime, host, record, person)
}

/** Return a tabless preview reply when the owner previews a tabless bot background run on mobile. */
export async function tryRevealTablessBackgroundPreview(input: {
  ctx: RpcContext
  host: StructuredAgentSessionHost
  requestedSessionId: string
  backgroundPreview?: true
  person: ReturnType<typeof callerTabPerson>
  record: AgentSessionConversationView
  revealed: StructuredAgentSessionReveal
  check: () => void
}): Promise<Extract<RpcResultByMethod['agentSession.reveal'], { ok: true }> | null> {
  const { ctx, host, requestedSessionId, backgroundPreview, person, record, revealed, check } =
    input
  if (
    !backgroundPreview ||
    person !== 'owner' ||
    record.tabPromotionPending === true ||
    !ctx.runtime.parts.bots?.lookAround ||
    !isBotBackgroundRun(ctx.runtime.parts.bots.lookAround, record)
  ) {
    return null
  }
  await ctx.runtime.parts.chats.prepareStructuredAgentSessionStartupRestoration?.()
  check()
  const current = host.deps.store.getConversation(record.sessionId) ?? record
  if (
    current.tabPromotionPending === true ||
    !isTablessBotBackgroundRun(ctx.runtime, host, current)
  ) {
    return null
  }
  for (const id of new Set([requestedSessionId, revealed.sessionId])) {
    ctx.runtime.parts.bots.markBotThreadSeen?.(id, ctx.callerScope)
  }
  const { sessionId, workspaceId, agent, readable } = revealed
  return {
    ok: true,
    sessionId,
    workspaceId,
    agent,
    readable,
    tabless: true,
    title: current.conversationName ?? defaultAgentChatLabel(agent)
  }
}

type TabPromotionOutcome = { ok: true } | { ok: false; refusal: AgentSessionWireRefusal }

async function publishPromotedTabWithRetry(
  context: RpcContext,
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<
  { published: true; personList: string | undefined } | { published: false; error: unknown }
> {
  const person = callerTabPerson(context.callerScope)
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = host.deps.store.getConversation(sessionId)
    if (!current || !needsTabForCaller(context.runtime, host, current, person)) {
      return { published: true, personList: undefined }
    }
    let personList: string | undefined
    try {
      await context.runtime.parts.chats.publishStructuredAgentSessionTab({
        person,
        workspaceId: current.location.workspaceId,
        sessionId: current.sessionId,
        agent: current.provider,
        capture: (surface) => {
          personList = surface.personList
        },
        activate: false
      })
      if (personList !== undefined) {
        return { published: true, personList }
      }
      const after = host.deps.store.getConversation(sessionId)
      if (!after || isOwnerDurableTabConfirmed(context.runtime, host, after)) {
        return { published: true, personList: undefined }
      }
      lastError = new Error('Promoted chat tab durable visibility was not committed')
    } catch (error) {
      lastError = error
    }
  }
  return { published: false, error: lastError }
}

function shouldPromoteBackgroundRun(input: {
  context: RpcContext
  host: StructuredAgentSessionHost
  record: AgentSessionConversationView
  opState: PromotionOpState | undefined
  replayed: boolean
  eligibleBeforeMutation: boolean
}): boolean {
  const { context, host, record, opState, replayed, eligibleBeforeMutation } = input
  const person = callerTabPerson(context.callerScope)
  if (replayed) {
    if (opState === 'promoted') {
      return false
    }
    if (record.tabPromotionPending === true) {
      return needsTabForCaller(context.runtime, host, record, person)
    }
    if (
      record.reopenedAt !== undefined ||
      host.deps.store.isSessionExplicitlyClosed?.(record.sessionId) === true
    ) {
      return false
    }
    if (opState === 'pending') {
      return needsTabForCaller(context.runtime, host, record, person)
    }
  }
  if (record.tabPromotionPending === true) {
    return needsTabForCaller(context.runtime, host, record, person)
  }
  return eligibleBeforeMutation
    ? needsTabForCaller(context.runtime, host, record, person)
    : isBotBackgroundRunNeedingTab(context.runtime, host, record, person)
}

async function recordUnconfirmedTabPromotion(input: {
  context: RpcContext
  host: StructuredAgentSessionHost
  sessionId: string
  opKey: string
  person: ReturnType<typeof callerTabPerson>
  message: string
  scope: string
  error: unknown
}): Promise<TabPromotionOutcome> {
  const { context, host, sessionId, opKey, person, message, scope, error } = input
  writePromotionOpState(context.runtime, opKey, 'pending')
  if (person === 'owner') {
    await persistTabPromotionPending(host, sessionId, true)
  }
  host.deps.logger.warn(message, { scope, sessionId, error })
  return {
    ok: false,
    refusal: refuse(
      'agent_session_operation_unknown',
      { reason: 'tabUnconfirmed' },
      'The chat may have been created, but its tab could not be confirmed.'
    )
  }
}

async function settlePromotedTabPresent(
  context: RpcContext,
  host: StructuredAgentSessionHost,
  record: AgentSessionConversationView,
  opKey: string,
  person: ReturnType<typeof callerTabPerson>
): Promise<TabPromotionOutcome> {
  markSessionPromoted(context.runtime, record.sessionId, opKey)
  if (person === 'owner' && record.tabPromotionPending === true) {
    await persistTabPromotionPending(host, record.sessionId, false)
  }
  return { ok: true }
}

/** Promote a tabless background run (Look around / Tidy-up) into a normal tab once a person engages in it. */
export async function promoteTablessBackgroundRunTab(input: {
  context: RpcContext
  host: StructuredAgentSessionHost
  sessionId: string
  clientOperationId: string
  replayed: boolean
  eligibleBeforeMutation: boolean
}): Promise<TabPromotionOutcome> {
  const { context, host, sessionId, clientOperationId, replayed, eligibleBeforeMutation } = input
  if (!isPersonRpcCaller(context) || context.orchestrationCaller !== undefined) {
    return { ok: true }
  }
  const opKey = promotionOpKey(sessionId, clientOperationId)
  const opState = readPromotionOpState(context.runtime, opKey)
  const initialRecord = host.deps.store.getConversation(sessionId)
  if (
    !initialRecord ||
    !shouldPromoteBackgroundRun({
      context,
      host,
      record: initialRecord,
      opState,
      replayed,
      eligibleBeforeMutation
    })
  ) {
    return { ok: true }
  }
  const person = callerTabPerson(context.callerScope)
  try {
    await context.runtime.parts.chats.prepareStructuredAgentSessionStartupRestoration?.()
  } catch (error) {
    const current = host.deps.store.getConversation(sessionId)
    if (!current) {
      return { ok: true }
    }
    if (!needsTabForCaller(context.runtime, host, current, person)) {
      return settlePromotedTabPresent(context, host, current, opKey, person)
    }
    return recordUnconfirmedTabPromotion({
      context,
      host,
      sessionId,
      opKey,
      person,
      message: 'restoring startup tabs before background run promotion failed',
      scope: 'background-run-tab-restore',
      error
    })
  }
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return { ok: true }
  }
  if (!needsTabForCaller(context.runtime, host, record, person)) {
    return settlePromotedTabPresent(context, host, record, opKey, person)
  }
  const result = await publishPromotedTabWithRetry(context, host, sessionId)
  if (!result.published) {
    return recordUnconfirmedTabPromotion({
      context,
      host,
      sessionId,
      opKey,
      person,
      message: 'promoting background run chat tab failed',
      scope: 'background-run-tab-promote',
      error: result.error
    })
  }
  markSessionPromoted(context.runtime, sessionId, opKey)
  if (
    result.personList === undefined &&
    host.deps.store.getConversation(sessionId)?.tabPromotionPending === true
  ) {
    await persistTabPromotionPending(host, sessionId, false)
  }
  if (context.caller?.kind === 'paired-device') {
    try {
      await context.runtime.parts.tabEdits?.clientTabNavigation?.selectCreated(
        result.personList ?? record.location.workspaceId,
        { sessionId: record.sessionId },
        context.caller.deviceId
      )
    } catch (error) {
      host.deps.logger.warn('selecting promoted background run chat tab on caller failed', {
        scope: 'background-run-tab-select',
        sessionId,
        error
      })
    }
  }
  return { ok: true }
}
