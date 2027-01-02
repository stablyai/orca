import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { callRemoteOwnedServer } from '../federation/remote-owned/remote-owned-calls'
import { serverSupports } from '../federation/remote-owned/remote-owned-server-capability'
import { OrchestrationError } from '../orchestration-error'
import { ORCHESTRATION_WORKER_TRANSFER_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { recordFleetEvent } from '../fleet-dashboard/fleet-event-bus'
import {
  lastSharedTip,
  nextTransferSeq,
  recordWorkerTransfer
} from '../db/worker-dispatch/worker-transfer-store'
import type {
  WorkerTransfer,
  WorkerTransferKind
} from '#shared/orchestration/transfer/worker-transfer-contract'
import type { TransferEndpoint } from './worker-transfer-endpoints'
import { noteOnServers } from './worker-transfer-notes'
import {
  hostApply,
  hostHeldCommits,
  hostPack,
  hostShareBases,
  userDataPath,
  type HostPack
} from './worker-transfer-host'
import {
  beginIncoming,
  discardStaged,
  readStagedChunk,
  writeIncomingChunk
} from './worker-transfer-staging'

const STEP_TIMEOUT_MS = 60_000
// Packing a large repository or checking out a review clone takes longer than one chunk.
const SLOW_STEP_TIMEOUT_MS = 10 * 60_000
const CHUNK_TRIES = 3
const RETRY_DELAY_MS = 2_000

type Step = 'Bases' | 'Haves' | 'Pack' | 'Read' | 'Receive' | 'Chunk' | 'Apply' | 'Discard'

async function step<T>(
  runtime: OrcaRuntimeService,
  endpoint: TransferEndpoint,
  name: Step,
  params: Record<string, unknown>,
  local: () => Promise<T>
): Promise<T> {
  if (endpoint.kind === 'here') {
    return local()
  }
  const answer = await callRemoteOwnedServer(runtime, endpoint.link, {
    method: `orchestration.workerTransfer${name}`,
    params,
    timeoutMs: name === 'Pack' || name === 'Apply' ? SLOW_STEP_TIMEOUT_MS : STEP_TIMEOUT_MS,
    whileLink: ['open']
  })
  if (typeof answer !== 'object' || answer === null) {
    throw new Error(`The transfer ${name} step on ${endpoint.name} answered nothing.`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each step's answer shape is fixed by its handler in worker-transfer-methods.ts, which calls the same host function as `local`.
  return answer as T
}

async function withRetries<T>(run: () => Promise<T>): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < CHUNK_TRIES; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1)))
    }
  }
  throw last
}

export type TransferRequest = {
  kind: WorkerTransferKind
  fromDispatchId: string
  source: TransferEndpoint
  target: TransferEndpoint
  toDispatchId: string | null
  targetKey: string
  includeUncommitted: boolean
  /** Send the tip even when the target holds it, so a review can always be made from it. */
  resend?: boolean
  paths: string[]
  review: boolean
  reviewName?: string
  maxBytes: number
  /** The mail the target worker gets, from what landed; none for a host target. */
  mail?: (landed: { seq: number; pack: HostPack }) => {
    subject: string
    body: string
  }
}

export type TransferResult = WorkerTransfer & {
  reviewPath: string | null
  skipped: string[]
  /** The repository the commits landed in on the target. */
  repo: string | null
}

/**
 * Moves a worker's commits or files to another host through this coordinator, the only side that
 * dials both: the source packs them, this side copies the pack in checked chunks, the target
 * verifies its size and checksum and lands it. Each side's staging is dropped whatever happens.
 */
export function relayTransfer(
  runtime: OrcaRuntimeService,
  request: TransferRequest
): Promise<TransferResult> {
  // One transfer at a time per worker and target, so each gets its own sequence number and ref.
  const key = `${request.fromDispatchId}\n${request.targetKey}`
  const run = (): Promise<TransferResult> => runTransfer(runtime, request)
  const next = (inFlight.get(key) ?? Promise.resolve()).then(run, run)
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  inFlight.set(key, settled)
  void settled.then(() => {
    if (inFlight.get(key) === settled) {
      inFlight.delete(key)
    }
  })
  return next
}

const inFlight = new Map<string, Promise<void>>()

async function runTransfer(
  runtime: OrcaRuntimeService,
  request: TransferRequest
): Promise<TransferResult> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { source, target } = request
  await requireTransferSupport(runtime, source)
  await requireTransferSupport(runtime, target)
  const packId = randomUUID().replaceAll('-', '').slice(0, 24)
  const receiveId = `${packId}-in`
  let basis: string[] = []
  if (request.kind === 'commits') {
    const since = lastSharedTip(db, request.fromDispatchId, request.targetKey)
    const basesParams = { dispatch: request.fromDispatchId, since }
    const { bases } = await step(runtime, source, 'Bases', basesParams, () =>
      hostShareBases(runtime, basesParams)
    )
    const havesParams = { dispatch: request.toDispatchId, commits: bases.slice(0, 16) }
    basis = (
      await step(runtime, target, 'Haves', havesParams, () => hostHeldCommits(runtime, havesParams))
    ).held
  }
  const packParams = {
    transferId: packId,
    dispatch: request.fromDispatchId,
    kind: request.kind,
    ...(request.kind === 'commits'
      ? {
          basis,
          includeUncommitted: request.includeUncommitted,
          ...(request.resend ? { resend: true } : {})
        }
      : { paths: request.paths }),
    maxBytes: request.maxBytes
  }
  const pack = await step(runtime, source, 'Pack', packParams, () => hostPack(runtime, packParams))
  let received = false
  try {
    const receive = { transferId: receiveId, bytes: pack.bytes, sha256: pack.sha256 }
    await step(runtime, target, 'Receive', receive, () =>
      beginIncoming(userDataPath(), receiveId, receive).then(() => ({ ok: true }))
    )
    received = true
    await copyChunks(runtime, { source, target, packId, receiveId, bytes: pack.bytes })
    const seq = nextTransferSeq(db, request.fromDispatchId, request.targetKey, request.kind)
    const apply = {
      transferId: receiveId,
      packId,
      kind: request.kind,
      dispatch: request.toDispatchId,
      fromDispatch: request.fromDispatchId,
      fromName: source.name,
      seq,
      tip: pack.tip,
      files: pack.files,
      review: request.review,
      ...(request.reviewName ? { reviewName: request.reviewName } : {})
    }
    const mail = request.mail?.({ seq, pack })
    const applyParams = { ...apply, ...(mail ? { mail } : {}) }
    const applied = await step(runtime, target, 'Apply', applyParams, () =>
      hostApply(runtime, applyParams)
    )
    received = false
    const transfer: WorkerTransfer = {
      id: packId,
      kind: request.kind,
      fromDispatchId: request.fromDispatchId,
      toDispatchId: request.toDispatchId,
      fromHost: source.name,
      toHost: target.name,
      seq,
      ref: applied.ref,
      tip: pack.tip,
      commitCount: pack.commitCount,
      files: pack.files,
      inbox: applied.inbox,
      reviewWorkspaceId: applied.reviewWorkspaceId,
      bytes: pack.bytes,
      createdAt: new Date().toISOString()
    }
    // The time each host lists it with is the one stamped here.
    recordWorkerTransfer(db, { ...transfer, targetKey: request.targetKey }, transfer.createdAt)
    await noteOnServers(
      runtime,
      {
        source: { endpoint: source, dispatch: request.fromDispatchId },
        target: { endpoint: target, dispatch: request.toDispatchId }
      },
      { ...transfer, targetKey: request.targetKey }
    )
    recordFleetEvent(db, {
      kind: request.kind === 'commits' ? 'commits_shared' : 'files_sent',
      environmentId: target.environmentId,
      name: target.name,
      pool: null,
      dispatchId: request.fromDispatchId,
      fromName: `${request.fromDispatchId} on ${source.name}`,
      toName: request.toDispatchId ? `${request.toDispatchId} on ${target.name}` : target.name,
      reason:
        request.kind === 'commits'
          ? `${pack.commitCount} commit${pack.commitCount === 1 ? '' : 's'}, ${pack.bytes} bytes`
          : `${pack.files.length} file${pack.files.length === 1 ? '' : 's'}, ${pack.bytes} bytes`
    })
    return {
      ...transfer,
      reviewPath: applied.reviewPath,
      skipped: pack.skipped,
      repo: applied.repo
    }
  } finally {
    const drop = (endpoint: TransferEndpoint, transferId: string) =>
      step(runtime, endpoint, 'Discard', { transferId }, () =>
        discardStaged(transferId).then(() => ({ ok: true }))
      ).catch(() => undefined)
    await drop(source, packId)
    if (received) {
      await drop(target, receiveId)
    }
  }
}

/** A paired server older than transfers would refuse the steps by name; say so up front. */
async function requireTransferSupport(
  runtime: OrcaRuntimeService,
  endpoint: TransferEndpoint
): Promise<void> {
  if (endpoint.kind === 'here') {
    return
  }
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(
    endpoint.environmentId
  )
  if (!(await serverSupports(runtime, server, ORCHESTRATION_WORKER_TRANSFER_RUNTIME_CAPABILITY))) {
    throw new OrchestrationError(
      'placement_refused',
      `${endpoint.name} is too old to move commits or files; update it first. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

async function copyChunks(
  runtime: OrcaRuntimeService,
  args: {
    source: TransferEndpoint
    target: TransferEndpoint
    packId: string
    receiveId: string
    bytes: number
  }
): Promise<void> {
  let offset = 0
  while (offset < args.bytes) {
    const read = { transferId: args.packId, offset }
    const chunk = await withRetries(() =>
      step<{ contentBase64: string; eof: boolean }>(runtime, args.source, 'Read', read, () =>
        readStagedChunk(read.transferId, read.offset)
      )
    )
    const length = Buffer.byteLength(chunk.contentBase64, 'base64')
    if (length === 0 || offset + length > args.bytes) {
      throw new Error('The source sent a broken chunk of the transfer.')
    }
    const write = { transferId: args.receiveId, offset, contentBase64: chunk.contentBase64 }
    const written = await withRetries(() =>
      step<{ size: number }>(runtime, args.target, 'Chunk', write, () =>
        writeIncomingChunk(write.transferId, write.offset, write.contentBase64)
      )
    )
    // The target says how much it holds: a chunk whose answer was lost is not sent twice.
    if (written.size <= offset || written.size > args.bytes) {
      throw new Error('The target holds an unexpected size of the transfer.')
    }
    offset = written.size
  }
}
