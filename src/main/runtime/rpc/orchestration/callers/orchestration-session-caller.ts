/** Resolve session identity before params, compatibility, receipts and dispatch branching; ids identify same-user callers, not credentials.
 * Refuse paired/SSH/WSL claims, provider ids that rotate on /clear, and non-live leases; a released (sleeping) one may act except as NEEDS_RUNNING_AGENT lists. Session identity overrides declarations and maps workers to minted handles/panes.
 * Without session evidence, a declared orca_session_id: may resolve a worker handle; a chat address alone identifies no caller. */
import {
  agentSessionLeaseAdmitsWriter,
  agentSessionLeaseIsReleased
} from '../../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  isOrcaSessionId,
  type OrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../../shared/orchestration/orchestration-session-caller-codes'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { ChatHostRuntime } from '../../../session-tabs/chat/structured-chat-host-contract'
import type {
  OrchestrationEntryCaller,
  OrchestrationSessionCaller
} from '../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { canonicalOrcaSessionId } from '../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import {
  resolveDeclaredCallerParty,
  resolveOrcaSessionParty,
  resolveOrchestrationParty
} from '../../../orchestration/addressing/orchestration-party'
import { lookupOrcaAgentSession } from '../../../orchestration/mailbox/routing/structured-session-mail-address'
import { conversationRecordReader } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { AgentSessionRecordStore } from '../../../agent-session/records/agent-session-record-store'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerHostScope } from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  BOT_ITEM_READ_METHOD_NAMES,
  BOT_ITEM_WRITE_METHOD_NAMES
} from '../../../../../shared/bots/items/bot-items'
import { CONNECTOR_POST_METHOD_NAMES } from '../../../../../shared/connector-action-contract'
import type { RpcRequest } from '../../core'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { isOwnBackgroundWakeSend } from '../../../orchestration/mailbox/senders/own-background-wake'
import type { OrchestrationCallerField } from '../../methods/orchestration/access/orchestration-method-access'
import { orchestrationDbClassLoading } from '../../../orchestration/db/orchestration-db-class'

export type OrchestrationRequestRoute = {
  /** Set only by the paired WebSocket route: the request came from another host's client. */
  pairedDeviceId?: string
}

export type ResolvedOrchestrationRequest = {
  /** The request with its declared caller bound to the session and its evidence reduced to it. */
  request: RpcRequest
  caller?: OrchestrationEntryCaller
}

const NO_EFFECTS = { effectsApplied: false } as const

/** A released (sleeping) session is still itself, so its background commands may act, except here. */
const NEEDS_RUNNING_AGENT: ReadonlySet<string> = new Set([
  // Each reads, or waits on and so holds back, the mail that wakes the session.
  'orchestration.check',
  'orchestration.ask',
  // Answers that the session is live.
  'orchestration.callerShow'
])

/** Non-orchestration methods whose authority depends on the calling session, so it is verified for them too. */
const SESSION_CALLER_METHODS: ReadonlySet<string> = new Set([
  'automation.create',
  'automation.update',
  'bots.connectors',
  'bots.github.signIn',
  'bots.wishes.ask',
  ...BOT_ITEM_WRITE_METHOD_NAMES,
  ...BOT_ITEM_READ_METHOD_NAMES,
  ...CONNECTOR_POST_METHOD_NAMES
])

/** Detect session evidence or a declared session caller synchronously so terminal calls avoid another async hop. */
export function needsOrchestrationCallerResolution(
  request: RpcRequest,
  callerField: OrchestrationCallerField | undefined
): boolean {
  if (SESSION_CALLER_METHODS.has(request.method)) {
    return request.orchestrationCompatibilityEvidence?.agentSessionId !== undefined
  }
  if (!request.method.startsWith('orchestration.')) {
    return false
  }
  return (
    request.orchestrationCompatibilityEvidence?.agentSessionId !== undefined ||
    declaredSessionAddress(request, callerField) !== undefined
  )
}

function declaredSessionAddress(
  request: RpcRequest,
  name: OrchestrationCallerField | undefined
): string | undefined {
  const params: unknown = request.params
  if (!name || !params || typeof params !== 'object' || Array.isArray(params)) {
    return undefined
  }
  const values: Record<string, unknown> = { ...params }
  const declared = values[name]
  return typeof declared === 'string' && parseOrcaSessionAddress(declared) ? declared : undefined
}

/** Capture before loading the DB or validating the session. A later turn in the same chat
 * must never receive credit for this start. This is retained only for an accepted caller. */
function workerTurnAtAdmission(request: RpcRequest, route: OrchestrationRequestRoute | undefined) {
  const evidence = request.orchestrationCompatibilityEvidence
  const id = evidence?.agentSessionId
  if (
    request.method !== 'orchestration.workerStart' ||
    route?.pairedDeviceId !== undefined ||
    evidence?.host ||
    typeof id !== 'string' ||
    !isOrcaSessionId(id)
  ) {
    return undefined
  }
  try {
    const turn = getStructuredAgentSessionHost()?.publishedWork(id)?.activeTurn
    return turn ? { turnId: turn.turnId, turnItemId: turn.item.itemId } : undefined
  } catch {
    // Background starts and hosts without a published turn still go through normal admission.
    return undefined
  }
}

/** Only for a request `needsOrchestrationCallerResolution` accepts. Throws the refusal, if any. */
export async function resolveOrchestrationSessionCaller(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  route: OrchestrationRequestRoute | undefined,
  /** The method's declared caller field (its access declaration), if it reads one. */
  callerField: OrchestrationCallerField | undefined
): Promise<ResolvedOrchestrationRequest> {
  const workerStartTurn = workerTurnAtAdmission(request, route)
  // Automation and bot writes resolve their session here, even before orchestration was ever used.
  const loading = orchestrationDbClassLoading()
  if (loading) {
    await loading
  }
  const evidence = request.orchestrationCompatibilityEvidence
  if (evidence?.agentSessionId === undefined) {
    return {
      request: bindDeclaredSessionAddress(
        runtime.parts.orchestration.getOrchestrationDb(),
        request,
        callerField
      )
    }
  }
  const claimed: unknown = evidence?.agentSessionId
  if (route?.pairedDeviceId !== undefined) {
    throw hostBoundary(
      'This request reached Orca from a paired client, and an Orca session ID identifies a caller only on the host that runs that session.'
    )
  }
  if (evidence?.host) {
    throw hostBoundary(
      `This command ran in ${evidence.host.kind === 'ssh' ? 'an SSH' : 'a WSL'} environment, and an Orca session ID identifies a caller only on the host that runs that session.`
    )
  }
  const { sessionId, record } = await readActingSessionRecord(runtime, claimed, request.method)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const caller: OrchestrationSessionCaller = Object.freeze({
    ...resolveOrcaSessionParty(sessionId, db),
    sessionId,
    workspaceId: record.location.workspaceId,
    ...(workerStartTurn && sessionId === record.sessionId ? { workerStartTurn } : {})
  })
  return {
    request: {
      ...request,
      params: bindDeclaredCaller(callerField, request, caller, db),
      // Session identity wins; discard terminal attestation on the same request.
      orchestrationCompatibilityEvidence: { agentSessionId: sessionId }
    },
    caller
  }
}

/** The record of the session an id names, refused unless that session runs on this host and may act now. */
export async function readActingSessionRecord(
  runtime: ChatHostRuntime,
  claimed: unknown,
  method: string
): Promise<{ sessionId: OrcaSessionId; record: AgentSessionRecord }> {
  if (typeof claimed !== 'string' || !isOrcaSessionId(claimed)) {
    throw new OrchestrationError(
      CODES.unknown,
      'The caller named an ID that is not an Orca session ID. No effects were applied.',
      NO_EFFECTS
    )
  }
  const record = await readSessionRecord(runtime, claimed)
  assertSessionCanAct(claimed, record, method)
  return { sessionId: claimed, record }
}

/** The workspace an acting session runs in, refused like readActingSessionRecord. */
export async function readActingSessionWorkspaceKey(
  runtime: ChatHostRuntime,
  sessionId: string,
  method: string
): Promise<string> {
  return (await readActingSessionRecord(runtime, sessionId, method)).record.location.workspaceId
}

async function readSessionRecord(
  runtime: ChatHostRuntime,
  sessionId: string
): Promise<AgentSessionRecord> {
  let store: AgentSessionRecordStore | null
  try {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    store = getStructuredAgentSessionHost()?.deps.store ?? null
  } catch {
    store = null
  }
  if (!store) {
    throw new OrchestrationError(
      CODES.notLive,
      `Agent session ${sessionId} cannot be verified: this Orca is not running its agent-session host. No effects were applied.`,
      NO_EFFECTS
    )
  }
  const found = lookupOrcaAgentSession(conversationRecordReader(store), sessionId)
  if (found.kind === 'found') {
    return store.requireWritableRecord(found.record.sessionId)
  }
  if (found.kind === 'provider-id') {
    throw new OrchestrationError(
      CODES.providerId,
      `${sessionId} is the provider's own session id, which changes on /clear. This session's Orca session ID is ${ORCA_SESSION_ADDRESS_PREFIX}${found.orcaSessionId}; set ${ORCA_AGENT_SESSION_ID_ENV}=${found.orcaSessionId} instead. No effects were applied.`,
      { ...NO_EFFECTS, orcaSessionId: found.orcaSessionId }
    )
  }
  throw new OrchestrationError(
    CODES.unknown,
    `No Orca agent session ${sessionId} exists on this host. No effects were applied.`,
    NO_EFFECTS
  )
}

function assertSessionCanAct(sessionId: string, record: AgentSessionRecord, method: string): void {
  if (!structuredWorkerHostScope(record.location)) {
    throw hostBoundary(
      `Agent session ${sessionId} runs on another host, and an Orca session ID identifies a caller only on the host that runs that session.`
    )
  }
  const { lease } = record
  if (
    agentSessionLeaseAdmitsWriter(lease) ||
    (agentSessionLeaseIsReleased(lease) && !NEEDS_RUNNING_AGENT.has(method))
  ) {
    return
  }
  const reason = agentSessionLeaseIsReleased(lease)
    ? 'is not running right now. Its commands can still send; it reads its mail once new mail or a user turn wakes it.'
    : lease.handoffStage !== null
      ? 'is changing owners on this host. Retry when that finishes.'
      : 'has no live owner on this host right now. Retry once it is running.'
  throw new OrchestrationError(
    CODES.notLive,
    `Agent session ${sessionId} ${reason} No effects were applied.`,
    NO_EFFECTS
  )
}

/** A request with no session id that declares an `orca_session_id:` caller: a worker's is its handle. */
function bindDeclaredSessionAddress(
  db: OrchestrationDb,
  request: RpcRequest,
  name: OrchestrationCallerField | undefined
): RpcRequest {
  const declared = declaredSessionAddress(request, name)
  const params: unknown = request.params
  if (!name || declared === undefined || !params || typeof params !== 'object') {
    return request
  }
  const party = resolveDeclaredCallerParty(declared, db)
  return { ...request, params: { ...params, [name]: party.address } }
}

/** Whether a declared caller names this session: any spelling that resolves to its party. */
function declaredNamesCaller(
  declared: unknown,
  caller: OrchestrationSessionCaller,
  db: OrchestrationDb
): boolean {
  if (typeof declared !== 'string') {
    return false
  }
  if (isOrcaSessionId(declared)) {
    return canonicalOrcaSessionId(declared) === caller.orcaSessionId
  }
  try {
    return resolveOrchestrationParty(declared, db).address === caller.address
  } catch {
    return false
  }
}

/** The declared caller, if any, must name this session; it is then replaced by its address. */
function bindDeclaredCaller(
  name: OrchestrationCallerField | undefined,
  { method, params }: Pick<RpcRequest, 'method' | 'params'>,
  caller: OrchestrationSessionCaller,
  db: OrchestrationDb
): unknown {
  if (!name || !params || typeof params !== 'object' || Array.isArray(params)) {
    return params
  }
  const values: Record<string, unknown> = { ...params }
  const declared = values[name]
  // The session's own background job waking it: still this caller, but sent as Orca's wake.
  if (method === 'orchestration.send' && isOwnBackgroundWakeSend(values, caller, db)) {
    values[name] = BACKGROUND_WAKE_SENDER
    return values
  }
  if (declared !== undefined && !declaredNamesCaller(declared, caller, db)) {
    throw consumerFenced(caller, String(declared))
  }
  // Check restart fallback may use only the session's own pane key.
  if (values.terminalPaneKey !== undefined && values.terminalPaneKey !== caller.paneKey) {
    throw consumerFenced(caller, `pane ${String(values.terminalPaneKey)}`)
  }
  values[name] = caller.address
  return values
}

function consumerFenced(caller: OrchestrationSessionCaller, declared: string): OrchestrationError {
  return new OrchestrationError(
    'consumer_fenced',
    `This caller is agent session ${caller.sessionId} and cannot act as ${declared}. No effects were applied.`,
    NO_EFFECTS
  )
}

function hostBoundary(reason: string): OrchestrationError {
  return new OrchestrationError(
    CODES.hostBoundary,
    `${reason} Run the command on that host. No effects were applied.`,
    NO_EFFECTS
  )
}
