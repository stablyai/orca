import { stampWorkerChatActsFor } from '../../../../../bots/team-share/bot-share-chats'
import { closeStructuredAgentSessionChild } from '../../../../agent-session/lifecycle/structured-agent-session-close'
/** Create structured workers directly; attach is not readiness, so hold the preamble until the agent takes it.
 * Open dispatches retain agents through the idle sweep; settled workers rest and restart on mail. The preamble is a turn, never keystrokes. */

import { randomUUID } from 'node:crypto'
import { isDefinitiveAgentSessionCreateRefusal } from '../../../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { readAgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureDetailText,
  quotedProviderDetail
} from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { antigravityListedFamilySelection } from '../../../../../acp/acp-dialects/antigravity-dialect'
import type { AgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { AgentMailPart } from '../../../../orchestration/mailbox/agent-mail-part'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { structuredPointerCallerKey } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost
} from '../../../../orchestration/turn-delivery/send-agent-turn'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  structuredWorkerHostScope,
  structuredWorkerIdentities,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation,
  type StructuredWorkerIdentity
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { homeTabListOf, type NewChatTabPerson } from '../../../../../bots/team-share/teammate-rules'
import {
  agentLaunchedTabTrackerFor,
  resolveAgentLauncherTabPlacement,
  type AgentTabLauncher
} from '../../../../session-tabs/layout/agent-launched-tab-placement'
import type { createStructuredAgentSessionForWorktree } from '../../structured-sessions/creation/structured-agent-session-create'
import { createStructuredAgentSessionForWorktreeLazily } from '../../structured-sessions/creation/structured-agent-session-create-lazy'

// The worker's handle, keyed by its root session: a reused worker outlives the Dispatch that created it.
// Its mail waits on journal edges only while mail is parked, through that mail's own watch.
const handlesBySessionId = new Map<string, string>()

/** Every stop/release/abandon must drop identity and parked mail across the worker's /clear lineage, even after restart lost its binding. */
export function releaseStructuredWorkerSession(
  workerSessionId: string | null | undefined,
  mail: Pick<AgentMailPart, 'forgetStructuredSessionMail'>
): void {
  if (!workerSessionId) {
    return
  }
  const handle = handlesBySessionId.get(workerSessionId)
  if (handle) {
    handlesBySessionId.delete(workerSessionId)
    structuredWorkerIdentities.forget(handle)
  }
  for (const sessionId of structuredWorkerSession({ sessionId: workerSessionId }).lineage) {
    mail.forgetStructuredSessionMail(sessionId)
  }
}

/** Bind a worker's session once; creation and reuse share it, so a worker given new work after abandon is released again. */
function ensureStructuredWorkerSessionBinding(
  identity: Pick<StructuredWorkerIdentity, 'sessionId' | 'handle'>
): void {
  if (!handlesBySessionId.has(identity.sessionId)) {
    handlesBySessionId.set(identity.sessionId, identity.handle)
  }
}

/** A reused worker's chat may have outlived its binding (abandon releases it); bind it again. */
export function rebindReusedStructuredWorker(handle: string, db: OrchestrationDb): void {
  const identity = resolveStructuredWorkerIdentity(handle, db)
  if (identity) {
    ensureStructuredWorkerSessionBinding(identity)
  }
}

/** A chat lists a leveled id's family with a level picker, so seed that row while the chat is at
 *  rest (#46913); without a saved listing to prove the family, the id stays. */
async function seedListedAntigravityFamily(
  host: StructuredAgentSessionHost,
  record: AgentSessionRecord
): Promise<Readonly<Record<string, string>> | undefined> {
  const { sessionId, provider, lease, options: requested } = record
  const listed =
    provider === 'antigravity' ? host.deps.modelCatalog?.peek(sessionId)?.models : undefined
  const options = requested && listed && antigravityListedFamilySelection(requested, listed)
  if (!options) {
    return requested
  }
  // agy accepts the level id too, so a refused rewrite keeps it rather than failing the start.
  try {
    const { options: seeded } = await host.deps.store.replaceSessionOptions({
      sessionId,
      fence: lease.runtimeFence,
      options,
      now: Date.now()
    })
    host.reads.publishStatus(sessionId)
    return seeded
  } catch (error) {
    console.warn("[orchestration] kept a worker's Antigravity level id", sessionId, error)
    return requested
  }
}

/** Whom a new worker chat acts for, stamped before it is founded, once its host can tell it is new. */
async function stampWorkerChat(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  sessionId: string,
  dispatchId: string
): Promise<void> {
  const dispatch = runtime.parts.orchestration
    .getOrchestrationDb()
    .dispatches.getDispatchContextById(dispatchId)
  if (dispatch) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    stampWorkerChatActsFor(runtime, worktreeId, sessionId, dispatch.starter_person ?? 'owner')
  }
}

export async function createStructuredWorkerSession(args: {
  runtime: OrcaRuntimeService
  worktreeId: string
  agent: TuiAgent
  dispatchId: string
  /** The dispatch's model, effort and inherited chat permission seeds. */
  options?: Readonly<Record<string, string>>
  launcher?: AgentTabLauncher
  person: NewChatTabPerson
}): Promise<{
  identity: StructuredWorkerIdentity
  host: StructuredAgentSessionHost
  /** The lease the create was admitted at. */
  fence: number
  /** The provider options the session launches with: the dispatch's model seed and explicit overrides replacing any other model's saved selection, or the host's new-chat seed when no model is named. */
  options?: Readonly<Record<string, string>>
}> {
  const sessionId = randomUUID()
  // Register before attach builds child env or missing ORCA_TERMINAL_HANDLE can misroute orchestration to the coordinator.
  // Assert the provisional local scope against the created record; discard non-local sessions.
  const identity = structuredWorkerIdentities.register({
    handle: mintStructuredWorkerHandle(),
    sessionId,
    agent: args.agent,
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    worktreeId: args.worktreeId,
    hostScope: { kind: 'local', hostId: 'local' }
  })
  let created: Awaited<ReturnType<typeof createStructuredAgentSessionForWorktree>> | undefined
  const list =
    args.person === 'no-one'
      ? null
      : homeTabListOf(args.person, args.worktreeId, args.runtime.parts.bots.records.list())
  const tabListWorktreeId = list === null ? null : list === 'host' ? args.worktreeId : list
  const inferredPlacement = tabListWorktreeId
    ? resolveAgentLauncherTabPlacement(args.runtime, tabListWorktreeId, args.launcher)
    : undefined
  const inferredTabPlacement:
    | { groupId: string; afterTabId: string; bestEffort: true }
    | undefined = inferredPlacement
    ? {
        groupId: inferredPlacement.groupId,
        afterTabId: inferredPlacement.afterTabId,
        bestEffort: true
      }
    : undefined
  const tracker = inferredPlacement ? agentLaunchedTabTrackerFor(args.runtime) : undefined
  if (inferredPlacement) {
    tracker?.recordChat(sessionId, inferredPlacement.launcherTabId)
  }
  try {
    await stampWorkerChat(args.runtime, args.worktreeId, sessionId, args.dispatchId)
    created = await createStructuredAgentSessionForWorktreeLazily({
      runtime: args.runtime,
      ensureHost: async () => {
        await args.runtime.parts.chatHost.ensureStructuredAgentSessionHost()
        return requireInstalledHost()
      },
      caller: { callerKey: structuredPointerCallerKey(args.dispatchId) },
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: null,
        // prepare supplies the host attach fingerprint; this in-process id has no replayed RPC create intent.
        payloadFingerprint: ''
      },
      worktree: `id:${args.worktreeId}`,
      agent: args.agent,
      person: args.person,
      ...(inferredTabPlacement ? { tabPlacement: inferredTabPlacement } : {}),
      // Absent, the host seeds the user's saved selection — the same fallback a chat gets.
      ...(args.options ? { options: args.options } : {}),
      // A named model replaces the saved selection so another model's options cannot ride along.
      ...(args.options?.model ? { optionsMode: 'replace-model-selection' as const } : {}),
      // Dispatching a worker is background work; it must not pull the surface away from the user.
      atRest: true,
      activate: false
    })
    if (!created.ok) {
      throw new OrchestrationError(
        'agent_unconfigured',
        `The structured ${args.agent} session for this worker was refused: ${created.refusal.message}`
      )
    }
    if (inferredPlacement && created.value.tabId) {
      tracker?.recordChat(
        created.value.sessionId,
        inferredPlacement.launcherTabId,
        created.value.tabId
      )
    }
    const host = requireInstalledHost()
    const record = host.deps.store.requireWritableRecord(sessionId)
    if (!record || !structuredWorkerHostScope(record.location)) {
      throw new OrchestrationError(
        'agent_unconfigured',
        'A structured worker must run on the local execution host outside WSL.'
      )
    }
    const options = await seedListedAntigravityFamily(host, record)
    ensureStructuredWorkerSessionBinding(identity)
    return { identity, host, fence: created.value.fence, options }
  } catch (error) {
    tracker?.forgetChat(sessionId, created?.ok ? created.value.tabId : undefined)
    // Failed post-create starts must retire the otherwise unowned live provider child.
    structuredWorkerIdentities.forget(identity.handle)
    if (structuredCreateMayHaveCommitted(created)) {
      await discardStructuredWorkerSession(sessionId, args.runtime)
    }
    throw error
  }
}

/** Only definitive refusal proves no session exists. Unknown/throws after attach may leave a live child and tab, so attempt cleanup. */
function structuredCreateMayHaveCommitted(
  created: Awaited<ReturnType<typeof createStructuredAgentSessionForWorktree>> | undefined
): boolean {
  return !created || created.ok || !isDefinitiveAgentSessionCreateRefusal(created.refusal.code)
}

/** Failed starts close the child, hide its durable tab, then retire its live tab only after successful close.
 * Keep the tab reachable if close throws. Later authority/preamble failures also use this cleanup. */
export async function discardStructuredWorkerSession(
  sessionId: string,
  runtime: OrcaRuntimeService
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    evictedBy: 'worker-start-failed',
    runtime
  })
  if (!outcome.stopped) {
    console.warn(
      '[orchestration] failed to discard a half-started structured worker',
      sessionId,
      outcome.reason
    )
  }
}

/** A submission reason as a clause: host sentences end in a period, legacy markers do not. */
function reasonClause(reason: string | null | undefined): string {
  return (reason ?? 'no reason given').replace(/[.\s]+$/, '')
}

/** What a preamble send reads of the host. */
type StructuredWorkerPreambleHost = StructuredAgentTurnHost & {
  reads: Pick<StructuredAgentSessionHost['reads'], 'agentStarting'>
  deps: {
    store: Pick<
      StructuredAgentSessionHost['deps']['store'],
      'selectWritableRecord' | 'requireWritableRecord'
    >
  }
}

/** Delivers the dispatch preamble as the worker's first turn. `pending`: the worker's agent had
 *  not taken it within the wait; the host still holds it for that agent, and never re-sends it.
 *  `starting`: likewise held, because that agent is still starting; names the held message. */
export async function sendStructuredWorkerPreamble(args: {
  host: StructuredWorkerPreambleHost
  sessionId: string
  dispatchId: string
  preamble: string
  /** Who the task is from (`dispatchTaskSource`), shown on the worker's turn. */
  from: AgentMessageSource
  /** The worker start's readiness budget, which the agent's start counts against. */
  budgetMs?: number
}): Promise<'accepted' | 'pending' | { state: 'starting'; clientMessageId: string }> {
  if (args.host.deps.store.selectWritableRecord(args.sessionId).kind === 'missing') {
    throw new Error('The structured worker session has no durable record to dispatch into.')
  }
  const fence = args.host.deps.store.requireWritableRecord(args.sessionId).lease.runtimeFence
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host: args.host,
    sessionId: args.sessionId,
    callerKey: structuredPointerCallerKey(args.dispatchId),
    ...(args.budgetMs === undefined ? {} : { budgetMs: args.budgetMs }),
    turn: {
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: args.preamble }],
        from: args.from
      },
      delivery: 'now',
      operationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: fence
    }
  })
  if (outcome.kind === 'refused') {
    throw new Error(`The dispatch preamble was refused: ${outcome.refusal.message}`)
  }
  const state = outcome.kind === 'queued' ? 'pending' : preambleDispatchState(outcome.submission)
  const starting = state === 'pending' && args.host.reads.agentStarting(args.sessionId)
  return starting ? { state: 'starting', clientMessageId: outcome.clientMessageId } : state
}

/** A sent preamble's verdict: acknowledged, or held for its agent; anything else throws. */
export function preambleDispatchState(
  submission: AgentJournalSubmission | undefined
): 'accepted' | 'pending' {
  if (submission?.dispatchState === 'accepted' || submission?.dispatchState === 'pending') {
    return submission.dispatchState
  }
  if (submission?.dispatchState === 'rejected') {
    const fact = readAgentSessionFailureFact(submission.rejection)
    // Name the failure detail unless the reason already quotes it.
    const detail = agentSessionFailureDetailText(fact)
    const quoted = detail ? quotedProviderDetail(detail) : ''
    const detailClause =
      quoted && !submission.reason?.includes(quoted) ? ` Details: ${quoted}.` : ''
    // Definitive rejection gets a typed non-delivery code so the coordinator can retry without a duplicate turn.
    throw new OrchestrationError(
      'dispatch_preamble_undelivered',
      `The dispatch preamble was not delivered${
        submission.rejection ? ` (${submission.rejection.kind})` : ''
      }: ${reasonClause(submission.reason)}.${detailClause}`,
      fact
        ? {
            failureKind: fact.kind,
            ...(fact.agentUpdate ? { agentUpdate: fact.agentUpdate } : {}),
            ...(detail ? { failureDetail: detail } : {})
          }
        : undefined
    )
  }
  // Only accepted proves delivery; adapter/transport unknown requires an outcome_unknown receipt that tells the coordinator to inspect.
  throw new OrchestrationError(
    'operation_unknown',
    `The dispatch preamble was submitted but not acknowledged (${submission?.dispatchState ?? 'unknown'}): ${reasonClause(submission?.reason)}.`
  )
}

function requireInstalledHost(): StructuredAgentSessionHost {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'Structured agent sessions are unavailable on this runtime.'
    )
  }
  return host
}
