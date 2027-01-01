import { createHash } from 'node:crypto'
import { isTerminalPromptMutation } from '#shared/orchestration/orchestration-rpc-contract'
import { ORCHESTRATION_SEND_HANDOVER_TYPE } from '#shared/rpc-contract/orchestration/orchestration-params'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../orchestration/addressing/orchestration-caller-identity'

export const EFFECT_FREE_WORKER_DONE_CHECKPOINT = JSON.stringify({
  pending: { effectFree: 'worker_done' }
})

const REPLAY_NUDGE_KEY = '__orcaReplayNudge'
const HANDOVER_ITEM_RECOVERY_KEY = '__orcaHandoverItemRecovery'

export type MutationReplayNudge =
  | { kind: 'messages'; targets: { to: string; type: string }[] }
  | { kind: 'federation'; runId?: string; environmentId?: string }

export type HandoverItemTransferRecovery = {
  operationId: string
  botId: string
  sourceChatId: string
  sourceChatTitle: string | null
  targetChatId: string
  targetSessionId: string
  targetChatTitle: string | null
  subject: string
  item: {
    uid: string
    number: number
    title: string
    chatId: string
  }
}

const CALLER_ORCA_SESSION_ID_KEY = '__orcaCallerOrcaSessionId'
// A paired Orca's address names its conversation, so one Run's receipt never answers another's.
const PEER_CALLER_KEY = '__orcaPeerCaller'

export function replayStableCallerParams(
  runtime: OrcaRuntimeService,
  params: unknown,
  caller?: OrchestrationEntryCaller,
  method?: string
): unknown {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return params
  }
  const source = params as Record<string, unknown>
  // Absent for terminal callers, so their payload hashes are unchanged.
  const result: Record<string, unknown> =
    caller?.kind === 'peer'
      ? { ...source, [PEER_CALLER_KEY]: caller.address }
      : caller?.orcaSessionId
        ? { ...source, [CALLER_ORCA_SESSION_ID_KEY]: caller.orcaSessionId }
        : { ...source }
  if (method === 'orchestration.federationImport' && Array.isArray(result.items)) {
    result.items = result.items.map((item: Record<string, unknown>) => {
      const { answerSenderReport: _answer, ...canonical } = item
      return canonical
    })
  }
  delete result.waitSubmitMs
  for (const property of ['from', 'callerTerminalHandle', 'terminal'] as const) {
    const handle = source[property]
    if (typeof handle !== 'string') {
      continue
    }
    const paneKey =
      property === 'from' && typeof source.senderPaneKey === 'string'
        ? source.senderPaneKey
        : runtime.parts.records.getTerminalPaneKey(handle)
    if (paneKey) {
      const leafId = parsePaneKey(paneKey)?.leafId
      result[property] = leafId ? { paneLeafId: leafId } : { paneKey }
    }
  }
  return result
}

export function hashCanonical(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex')
}

export function readPromptBasePayloadHash(payloadHash: string): string {
  return payloadHash.split(':', 1)[0] ?? payloadHash
}

/** Absent on receipts recorded before the binding was hashed into the payload. */
export function readPromptBindingPayloadHash(payloadHash: string): string | null {
  const separator = payloadHash.indexOf(':')
  return separator === -1 ? null : payloadHash.slice(separator + 1)
}

/** Gone or unreadable prompt terminals count as changed bindings. */
export function readTerminalPromptBindingHash(
  runtime: OrcaRuntimeService,
  handle: string
): string | null {
  try {
    return hashCanonical(runtime.parts.input.getTerminalPromptRequestBinding(handle))
  } catch {
    return null
  }
}

/** A stored `observation` only describes the incarnation the prompt was written to. */
export function markReplayedPromptIncarnationReplaced(receipt: unknown): unknown {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return receipt
  }
  const send = (receipt as { send?: { prompt?: { observation?: string } } }).send
  if (!send?.prompt) {
    return receipt
  }
  return {
    ...(receipt as Record<string, unknown>),
    send: { ...send, prompt: { ...send.prompt, observation: 'incarnation_replaced' } }
  }
}

export function shouldObserveCompletedMutation(
  method: string,
  params: unknown,
  receipt: unknown
): boolean {
  if (hasReplayObservationMetadata(receipt) || readWorkerDoneReplayNudge(method, params, receipt)) {
    return true
  }
  if (!isTerminalPromptMutation(method, params)) {
    return false
  }
  const waitSubmitMs = (params as { waitSubmitMs?: unknown }).waitSubmitMs
  if (typeof waitSubmitMs !== 'number' || waitSubmitMs <= 0) {
    return false
  }
  const stages = (receipt as { send?: { prompt?: { stages?: unknown } } } | null)?.send?.prompt
    ?.stages
  return Array.isArray(stages) && !stages.includes('turn_started')
}

export function attachMutationReplayNudge<T>(receipt: T, replayNudge: MutationReplayNudge): T {
  return receipt && typeof receipt === 'object' && !Array.isArray(receipt)
    ? { ...receipt, [REPLAY_NUDGE_KEY]: replayNudge }
    : receipt
}

export function readMutationReplayNudge(receipt: unknown): MutationReplayNudge | undefined {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return undefined
  }
  const value = (receipt as Record<string, unknown>)[REPLAY_NUDGE_KEY]
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const candidate: {
    kind?: unknown
    targets?: unknown
    runId?: unknown
    environmentId?: unknown
  } = value
  if (candidate.kind === 'federation') {
    return (candidate.runId === undefined || typeof candidate.runId === 'string') &&
      (candidate.environmentId === undefined || typeof candidate.environmentId === 'string')
      ? {
          kind: 'federation',
          ...(candidate.runId ? { runId: candidate.runId } : {}),
          ...(candidate.environmentId ? { environmentId: candidate.environmentId } : {})
        }
      : undefined
  }
  if (candidate.kind !== 'messages' || !Array.isArray(candidate.targets)) {
    return undefined
  }
  const targets = candidate.targets.filter((target): target is { to: string; type: string } =>
    Boolean(
      target &&
      typeof target === 'object' &&
      typeof (target as { to?: unknown }).to === 'string' &&
      typeof (target as { type?: unknown }).type === 'string'
    )
  )
  return targets.length === candidate.targets.length && targets.length > 0
    ? { kind: 'messages', targets }
    : undefined
}

export function attachHandoverItemRecovery<T>(
  receipt: T,
  recovery: HandoverItemTransferRecovery
): T {
  return receipt && typeof receipt === 'object' && !Array.isArray(receipt)
    ? { ...receipt, [HANDOVER_ITEM_RECOVERY_KEY]: recovery }
    : receipt
}

export function readHandoverItemRecovery(
  receipt: unknown
): HandoverItemTransferRecovery | undefined {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return undefined
  }
  const container: Record<string, unknown> = Object.fromEntries(Object.entries(receipt))
  const value = container[HANDOVER_ITEM_RECOVERY_KEY]
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  const rawItem = obj.item
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
    return undefined
  }
  const item: Record<string, unknown> = Object.fromEntries(Object.entries(rawItem))
  if (
    typeof obj.operationId !== 'string' ||
    typeof obj.botId !== 'string' ||
    typeof obj.sourceChatId !== 'string' ||
    (obj.sourceChatTitle !== null && typeof obj.sourceChatTitle !== 'string') ||
    typeof obj.targetChatId !== 'string' ||
    typeof obj.targetSessionId !== 'string' ||
    (obj.targetChatTitle !== null && typeof obj.targetChatTitle !== 'string') ||
    typeof obj.subject !== 'string' ||
    typeof item.uid !== 'string' ||
    typeof item.number !== 'number' ||
    !Number.isSafeInteger(item.number) ||
    typeof item.title !== 'string' ||
    typeof item.chatId !== 'string'
  ) {
    return undefined
  }
  return {
    operationId: obj.operationId,
    botId: obj.botId,
    sourceChatId: obj.sourceChatId,
    sourceChatTitle: obj.sourceChatTitle,
    targetChatId: obj.targetChatId,
    targetSessionId: obj.targetSessionId,
    targetChatTitle: obj.targetChatTitle,
    subject: obj.subject,
    item: {
      uid: item.uid,
      number: item.number,
      title: item.title,
      chatId: item.chatId
    }
  }
}

export function hasReplayObservationMetadata(receipt: unknown): boolean {
  return Boolean(readMutationReplayNudge(receipt) || readHandoverItemRecovery(receipt))
}

export function stripMutationReplayNudge(receipt: unknown): unknown {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return receipt
  }
  const result = { ...(receipt as Record<string, unknown>) }
  delete result[REPLAY_NUDGE_KEY]
  delete result[HANDOVER_ITEM_RECOVERY_KEY]
  return result
}

export function isResumablePendingWorkerDone(
  method: string,
  params: unknown,
  receipt: string | null
): boolean {
  return isWorkerDoneSend(method, params) && receipt === EFFECT_FREE_WORKER_DONE_CHECKPOINT
}

export function readWorkerDoneReplayNudge(
  method: string,
  params: unknown,
  receipt: unknown
): { to: string; type: string } | undefined {
  if (!isWorkerDoneSend(method, params) || !receipt || typeof receipt !== 'object') {
    return undefined
  }
  const result = receipt as { lifecycle?: unknown; message?: unknown }
  if (!result.lifecycle || typeof result.lifecycle !== 'object') {
    return undefined
  }
  const action = (result.lifecycle as { action?: unknown }).action
  if (action !== 'completed' && action !== 'failed' && action !== 'rejected') {
    return undefined
  }
  if (!result.message || typeof result.message !== 'object') {
    return undefined
  }
  const row = result.message as { to_handle?: unknown; type?: unknown }
  return typeof row.to_handle === 'string' && typeof row.type === 'string'
    ? { to: row.to_handle, type: row.type }
    : undefined
}

export function attachMutationReceipt(
  result: unknown,
  requestId: string,
  replayed: boolean
): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { result, mutation: { requestId, replayed } }
  }
  return { ...(result as Record<string, unknown>), mutation: { requestId, replayed } }
}

export function getPendingWorkerStartRecovery(
  method: string,
  receipt: string | null
): { dispatchId: string } | undefined {
  // A send to a finished worker accepts a follow-up worker-start the same way.
  if ((method !== 'orchestration.workerStart' && method !== 'orchestration.send') || !receipt) {
    return undefined
  }
  try {
    const parsed = JSON.parse(receipt) as { accepted?: { dispatchId?: unknown } }
    return typeof parsed.accepted?.dispatchId === 'string'
      ? { dispatchId: parsed.accepted.dispatchId }
      : undefined
  } catch {
    return undefined
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize)
  }
  if (!value || typeof value !== 'object') {
    return value
  }
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(source).sort()) {
    if (source[key] !== undefined) {
      result[key] = canonicalize(source[key])
    }
  }
  return result
}

function isWorkerDoneSend(method: string, params: unknown): boolean {
  return (
    method === 'orchestration.send' &&
    Boolean(params) &&
    typeof params === 'object' &&
    !Array.isArray(params) &&
    (params as { type?: unknown }).type === 'worker_done'
  )
}

/** Mutations whose handler checkpoints before its effect; a pending row without one never reached it. */
export const CHECKPOINT_RESUMED_METHODS: ReadonlySet<string> = new Set(['agent.send'])

/** Same-bot handovers also checkpoint their materialized target and operation ID before delivery. */
export function isCheckpointResumedMutation(method: string, params: unknown): boolean {
  return (
    CHECKPOINT_RESUMED_METHODS.has(method) ||
    (method === 'orchestration.send' &&
      params !== null &&
      typeof params === 'object' &&
      !Array.isArray(params) &&
      'type' in params &&
      params.type === ORCHESTRATION_SEND_HANDOVER_TYPE)
  )
}

/** True when a failed mutation proved zero side effects via `{ effectsApplied: false }`. */
function isDefiniteNoEffectError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('data' in error)) {
    return false
  }
  const { data } = error
  return Boolean(
    data && typeof data === 'object' && 'effectsApplied' in data && data.effectsApplied === false
  )
}

/** True when a failed mutation attempt may safely delete its pending receipt row. Never discards
 *  a resumed pending checkpoint: the current attempt's `effectsApplied: false` cannot prove that an
 *  earlier attempt before restart had no side effects. */
export function shouldDiscardPendingMutationReceipt(args: {
  recordedResult: boolean
  isPromptMutation: boolean
  checkpointResumed: boolean
  effectPossible: boolean
  hasPendingCheckpoint: boolean
  error: unknown
}): boolean {
  if (
    args.recordedResult ||
    (args.error instanceof Error && 'code' in args.error && args.error.code === 'operation_unknown')
  ) {
    return false
  }
  return (
    !(args.isPromptMutation || args.checkpointResumed) ||
    !args.effectPossible ||
    (!args.isPromptMutation &&
      args.checkpointResumed &&
      !args.hasPendingCheckpoint &&
      isDefiniteNoEffectError(args.error))
  )
}

export function readPendingCheckpoint(receipt: string | null): unknown {
  if (!receipt) {
    return undefined
  }
  try {
    return JSON.parse(receipt) ?? undefined
  } catch {
    return undefined
  }
}
