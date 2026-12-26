// A paired desktop's download that a feature claims when it begins (the desktop says which page and
// document started it). Claimed bytes go only to that feature (buffered for small secrets or
// streamed straight to its sink), never to the workspace; anything unclaimed takes the ordinary path.

import type { BrowserClientFileChannelWriteResult } from '../../../../shared/browser/client-hosting/browser-client-file-channel-protocol'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

import { BROWSER_CLIENT_DOWNLOAD_TRANSFER_IDLE_TIMEOUT_MS } from './browser-client-download-transfers'
import { BoundedMap } from '../../../../shared/collections/bounded-map'

export type ClientDownloadStart = {
  browserPageId: string
  workspaceId: string
  pageHostGeneration: number
  filename: string
  documentUrl: string
  /** An agent's `download` on the page asked for it (the desktop marks it). */
  agentDownload?: boolean
  confirmationOwner?: string
  canCheckConfirmation?: boolean
}

export type ClientDownloadSink = {
  write(chunk: Buffer): Promise<void>
  commit(isCurrent: () => boolean): Promise<boolean>
  abort(): Promise<void>
}

type ClientDownloadClaimBase = {
  maxBytes: number
  /** Shown on the desktop as where the download went. */
  label: string
  /** Only report success after `take` finishes. */
  confirmsTake?: boolean
}

export type BufferedClientDownloadClaim = ClientDownloadClaimBase & {
  /** Check current before committing a confirmed download, even after a slow handoff. */
  take(
    download: { bytes: Buffer } | { reason: string },
    current?: () => boolean,
    beginCommit?: () => void,
    settled?: Promise<unknown>
  ): Promise<void>
}

export type StreamingClientDownloadClaim = ClientDownloadClaimBase & {
  /** Streams chunks into a sink instead of buffering up to maxBytes in memory. */
  openSink(): Promise<ClientDownloadSink>
  /** Called once after commit, save error, or abort/disconnect. */
  take(download: { committed: true } | { error: unknown } | { reason: string }): Promise<void>
}

export type ClientDownloadClaim = BufferedClientDownloadClaim | StreamingClientDownloadClaim

export type ClientDownloadClaimant = (start: ClientDownloadStart) => ClientDownloadClaim | null

type Pending = {
  key: string
  start: ClientDownloadStart
  claim: ClientDownloadClaim
  chunks: Buffer[]
  sink: ClientDownloadSink | null
  received: number
  tooLarge: boolean
  canceled: boolean
  idleTimer?: NodeJS.Timeout
  committing?: boolean
  confirmation?: { generation: number; owner?: string } & PromiseWithResolvers<WriteResult | false>
  retired: boolean
  handedOver: boolean
  operations: Promise<void>
  onSettled: () => void
}

type PrepareClaim = (start: ClientDownloadStart) =>
  | {
      load(): Promise<boolean>
      current(): boolean
      dispose(): void
    }
  | undefined

type ClaimOutcome = Parameters<ClientDownloadClaim['take']>[0]
type WriteResult = Omit<BrowserClientFileChannelWriteResult, 'accepted'>

export const CLIENT_DOWNLOAD_LIMIT = 16
const SETTLED_ERROR = 'browser_client_download_transfer_settled'

let claimant: ClientDownloadClaimant | null = null
const pending = new Map<string, Pending>()
// Handoffs have received all bytes. Waiting for a destination must not evict a streaming download.
const confirming = new Map<string, Pending>()
// Claimed transfers already handed over or dropped: their late chunks must never reach the workspace.
const settled = new BoundedMap<string, Pending['confirmation']>({ maxEntries: 256 })
// A desktop can still be staging its first chunk when the claim expires. Never route it as a new file.
const expiredByPage = new Map<string, Map<string, number>>()

let prepareClaim: PrepareClaim | undefined

export function setClientDownloadClaimant(
  next: ClientDownloadClaimant | null,
  prepare?: typeof prepareClaim
): void {
  claimant = next
  prepareClaim = prepare
}

type NextPageClaim = { claim: ClientDownloadClaim; began: () => void }
// An agent's `download --path`: the page's next download, before any other claimant sees it.
const nextByPage = new Map<string, NextPageClaim>()

export function clientDownloadPreparation(start: ClientDownloadStart): typeof prepareClaim {
  return start.agentDownload && nextByPage.has(start.browserPageId) ? undefined : prepareClaim
}

/** null while another download already waits on this page. `release` drops it only if it never began. */
export function claimNextClientDownload(
  browserPageId: string,
  claim: ClientDownloadClaim
): { began: Promise<void>; release(): void } | null {
  if (nextByPage.has(browserPageId)) {
    return null
  }
  const began = Promise.withResolvers<void>()
  const entry = { claim, began: began.resolve }
  nextByPage.set(browserPageId, entry)
  return {
    began: began.promise,
    release: () => {
      if (nextByPage.get(browserPageId) === entry) {
        nextByPage.delete(browserPageId)
      }
    }
  }
}

const keyOf = (browserPageId: string, transferId: string): string =>
  `${browserPageId}\0${transferId}`

const isLive = (entry: Pending): boolean => !entry.canceled && pending.get(entry.key) === entry

function assertLive(entry: Pending): void {
  if (!isLive(entry)) {
    throw new Error(SETTLED_ERROR)
  }
}

function serialize<T>(entry: Pending, operation: () => Promise<T>): Promise<T> {
  const running = entry.operations.then(operation, operation)
  entry.operations = running.then(
    () => undefined,
    () => undefined
  )
  return running
}

function retireEntry(entry: Pending): void {
  if (entry.retired) {
    return
  }
  entry.retired = true
  clearTimeout(entry.idleTimer)
  if (pending.get(entry.key) === entry) {
    pending.delete(entry.key)
  }
  confirming.delete(entry.key)
  entry.onSettled()
  settled.set(entry.key, entry.confirmation)
  entry.chunks = []
}

async function cleanupSink(entry: Pending): Promise<void> {
  const sink = entry.sink
  entry.sink = null
  await sink?.abort().catch(() => {})
}

function handOver(entry: Pending, download: ClaimOutcome): Promise<void> {
  retireEntry(entry)
  if (entry.handedOver) {
    return Promise.resolve()
  }
  entry.handedOver = true
  const claim = entry.claim
  const taken =
    'reason' in download
      ? claim.take(download)
      : 'openSink' in claim
        ? 'bytes' in download
          ? Promise.resolve()
          : claim.take(download)
        : 'bytes' in download
          ? claim.take(download)
          : Promise.resolve()
  taken.catch((error: unknown) => {
    console.warn('[browser-downloads] a claimed download could not be handed over', error)
  })
  return taken
}

function abortEntry(entry: Pending, reason: string): Promise<void> {
  entry.canceled = true
  entry.confirmation?.resolve({ canceled: true })
  retireEntry(entry)
  return serialize(entry, async () => {
    await cleanupSink(entry)
    await handOver(entry, { reason }).catch(() => undefined)
  })
}

function needsConfirmation(claim: ClientDownloadClaim): claim is BufferedClientDownloadClaim {
  return claim.confirmsTake === true && !('openSink' in claim)
}

// A claimed key needs its slot before upload. Keep ordinary transfers on their own budget.
function displacedClaim(
  claim: ClientDownloadClaim,
  previous: Pending | undefined
): Pending | undefined {
  const buffered = needsConfirmation(claim)
  let count = buffered ? confirming.size : 0
  let oldest: Pending | undefined
  for (const entry of pending.values()) {
    if (entry !== previous && needsConfirmation(entry.claim) === buffered) {
      count++
      oldest ??= entry
    }
  }
  if (count < CLIENT_DOWNLOAD_LIMIT) {
    return undefined
  }
  if (buffered) {
    throw new Error('browser_client_download_busy')
  }
  return oldest
}

/** Resolves whether a claimant took the download as it began; `onSettled` runs once it is handed
 *  over or dropped, so the caller can stop watching the desktop's connection. */
export function beginClientDownload(
  transferId: string,
  start: ClientDownloadStart,
  onSettled: () => void = () => {}
): boolean {
  const key = keyOf(start.browserPageId, transferId)
  const expired = expiredByPage.get(start.browserPageId)
  if (confirming.has(key) || expired?.has(transferId)) {
    throw new Error(SETTLED_ERROR)
  }
  const next = start.agentDownload ? nextByPage.get(start.browserPageId) : undefined
  const claim = next?.claim ?? claimant?.(start) ?? null
  if (!claim) {
    return false
  }
  if (needsConfirmation(claim) && expired && expired.size >= 256) {
    throw new Error('browser_client_download_busy')
  }
  const previous = pending.get(key)
  const displaced = displacedClaim(claim, previous)
  if (next) {
    nextByPage.delete(start.browserPageId)
    next.began()
  }
  if (previous) {
    void abortEntry(previous, 'the download was replaced.')
    settled.delete(key)
  }
  if (displaced) {
    void abortEntry(displaced, 'the download was dropped while too many were waiting.')
  }
  const entry: Pending = {
    key,
    start,
    claim,
    chunks: [],
    sink: null,
    received: 0,
    tooLarge: false,
    canceled: false,
    retired: false,
    handedOver: false,
    operations: Promise.resolve(),
    onSettled
  }
  if (needsConfirmation(claim)) {
    entry.idleTimer = setTimeout(() => {
      if (isLive(entry)) {
        const ids = expiredByPage.get(start.browserPageId) ?? new Map<string, number>()
        ids.set(transferId, start.pageHostGeneration)
        expiredByPage.set(start.browserPageId, ids)
      }
      if (!entry.committing) {
        void abortEntry(entry, 'the download timed out.')
      }
    }, BROWSER_CLIENT_DOWNLOAD_TRANSFER_IDLE_TIMEOUT_MS).unref()
  }
  pending.set(key, entry)
  return true
}

export function releasePageClaims(pageId: string, generation?: number): void {
  const expired = expiredByPage.get(pageId)
  if (expired) {
    for (const [id, owner] of expired) {
      if (generation === undefined || owner === generation) {
        expired.delete(id)
      }
    }
    if (!expired.size) {
      expiredByPage.delete(pageId)
    }
  }
  for (const entry of [...pending.values(), ...confirming.values()]) {
    const { browserPageId, pageHostGeneration } = entry.start
    if (
      !entry.committing &&
      needsConfirmation(entry.claim) &&
      browserPageId === pageId &&
      (generation === undefined || generation === pageHostGeneration)
    ) {
      void abortEntry(entry, 'the page was closed.')
    }
  }
}

export function confirmsBufferedClaim(pageId: string, transferId: string): boolean {
  const entry = pending.get(keyOf(pageId, transferId))
  return !!entry && needsConfirmation(entry.claim)
}

type Chunk = { pageHostGeneration: number; contentBase64: string; offset: number; final: boolean }

/** null when the transfer wasn't claimed; otherwise the write's acknowledgement. */
export async function writeClaimedClientDownload(
  chunk: Chunk & { browserPageId: string; transferId: string; confirmOnly?: true },
  isCurrent?: () => boolean,
  confirmationOwner?: string
): Promise<WriteResult | null> {
  const key = keyOf(chunk.browserPageId, chunk.transferId)
  if (chunk.confirmOnly) {
    const reply = confirming.get(key)?.confirmation ?? settled.peek(key)
    return readConfirmation(reply, chunk.pageHostGeneration, confirmationOwner)
  }
  if (
    settled.has(key) ||
    confirming.has(key) ||
    expiredByPage.get(chunk.browserPageId)?.has(chunk.transferId)
  ) {
    throw new Error(SETTLED_ERROR)
  }
  const entry = pending.get(key)
  return entry ? serialize(entry, () => writeEntryChunk(entry, chunk, isCurrent)) : null
}

async function confirmBufferedDownload(
  claim: BufferedClientDownloadClaim,
  download: Parameters<BufferedClientDownloadClaim['take']>[0],
  entry: Pending,
  isCurrent?: () => boolean
): Promise<WriteResult> {
  const current = () => !entry.canceled && isCurrent?.() !== false
  const take = async (): Promise<WriteResult | false> => {
    try {
      const beginCommit = () => {
        entry.committing = true
      }
      await claim.take(download, current, beginCommit, entry.confirmation?.promise)
      return { workspaceRelativePath: claim.label }
    } catch {
      return !entry.committing && !current() ? { canceled: true } : false
    } finally {
      retireEntry(entry)
    }
  }
  const { pageHostGeneration: generation, confirmationOwner: owner } = entry.start
  entry.confirmation = { generation, owner, ...Promise.withResolvers<WriteResult | false>() }
  void take().then(entry.confirmation.resolve, entry.confirmation.reject)
  // Older desktops treat a pending reply as a failed write. Leave margin on their 30 s request.
  const wait = entry.start.canCheckConfirmation ? 5_000 : 25_000
  const reply = await readConfirmation(entry.confirmation, generation, owner, wait)
  if (reply.confirmationPending && !entry.start.canCheckConfirmation && !entry.committing) {
    void abortEntry(entry, 'the download timed out.')
    return { canceled: true }
  }
  return reply
}

// Bound each reply so a slow save cannot time out the desktop's shared lease.
async function readConfirmation(
  confirmation: Pending['confirmation'],
  generation: number,
  owner?: string,
  wait = 5_000
): Promise<WriteResult> {
  if (!confirmation || confirmation.generation !== generation || confirmation.owner !== owner) {
    throw new Error(SETTLED_ERROR)
  }
  const result = await withTimeout(confirmation.promise, wait, null)
  if (result === false) {
    throw new Error('browser_client_download_refused')
  }
  return result ?? { confirmationPending: true, canCheckConfirmation: true }
}

async function finish(
  entry: Pending,
  download: ClaimOutcome,
  isCurrent?: () => boolean
): Promise<WriteResult> {
  const { claim } = entry
  if (needsConfirmation(claim) && ('bytes' in download || 'reason' in download)) {
    pending.delete(entry.key)
    confirming.set(entry.key, entry)
    entry.handedOver = true
    return confirmBufferedDownload(claim, download, entry, isCurrent)
  }
  const taken = handOver(entry, download)
  if (claim.confirmsTake) {
    await taken
  }
  return { workspaceRelativePath: entry.claim.label }
}

async function writeEntryChunk(
  entry: Pending,
  chunk: Chunk,
  isCurrent?: () => boolean
): Promise<WriteResult> {
  assertLive(entry)
  if (
    chunk.pageHostGeneration !== entry.start.pageHostGeneration ||
    chunk.offset !== entry.received
  ) {
    entry.canceled = true
    await cleanupSink(entry)
    void handOver(entry, { reason: 'the download stream broke.' })
    throw new Error('browser_client_download_transfer_stale')
  }
  entry.idleTimer?.refresh()
  const bytes = Buffer.from(chunk.contentBase64, 'base64')
  const nextReceived = entry.received + bytes.byteLength
  if (entry.tooLarge || nextReceived > entry.claim.maxBytes) {
    entry.received = nextReceived
    entry.tooLarge = true
    entry.chunks = []
    await cleanupSink(entry)
    assertLive(entry)
    return chunk.final
      ? finish(entry, { reason: 'the file is too large to be what was expected.' }, isCurrent)
      : {}
  }
  if (!('openSink' in entry.claim)) {
    entry.received = nextReceived
    entry.chunks.push(bytes)
    if (!chunk.final) {
      return {}
    }
    const chunks = entry.chunks
    entry.chunks = []
    const contents = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
    return finish(entry, { bytes: contents }, isCurrent)
  }
  try {
    let sink = entry.sink
    if (!sink) {
      sink = await entry.claim.openSink()
      entry.sink = sink
      assertLive(entry)
    }
    if (bytes.byteLength > 0) {
      await sink.write(bytes)
    }
    entry.received = nextReceived
    if (!chunk.final) {
      assertLive(entry)
      return {}
    }
    let committed = false
    const commit = (): boolean => {
      if (!committed && isLive(entry)) {
        committed = true
        retireEntry(entry)
      }
      return committed
    }
    entry.sink = null
    if (!(await sink.commit(commit))) {
      throw new Error(SETTLED_ERROR)
    }
  } catch (error) {
    await cleanupSink(entry)
    if (entry.canceled || (error instanceof Error && error.message === SETTLED_ERROR)) {
      throw new Error(SETTLED_ERROR)
    }
    await finish(entry, { error })
    throw error
  }
  return finish(entry, { committed: true })
}

/** A cancelled, failed or disconnected claimed download still reaches its claimant, so it can
 *  clean up and say why. */
export function abortClaimedClientDownload(
  browserPageId: string,
  transferId: string,
  reason = 'the download was canceled.'
): boolean {
  const key = keyOf(browserPageId, transferId)
  const handoff = confirming.get(key)
  if (handoff) {
    if (!handoff.committing) {
      void abortEntry(handoff, reason)
    }
    return true
  }
  const entry = pending.get(key)
  if (!entry) {
    return settled.has(key) || expiredByPage.get(browserPageId)?.has(transferId) === true
  }
  void abortEntry(entry, reason)
  return true
}
