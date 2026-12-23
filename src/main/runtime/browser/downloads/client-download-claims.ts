// A paired desktop's download that a feature claims when it begins (the desktop says which page and
// document started it). Claimed bytes go only to that feature (buffered for small secrets or
// streamed straight to its sink), never to the workspace; anything unclaimed takes the ordinary path.

import { BoundedMap } from '../../../../shared/collections/bounded-map'
import {
  SETTLED_ERROR,
  type PrepareClaim,
  type ClientDownloadStart,
  type ClientDownloadClaimant,
  type Pending,
  type ClientDownloadClaim,
  type ClaimOutcome,
  type WriteResult,
  deliverClientDownload,
  confirmBufferedDownload,
  readConfirmation,
  needsConfirmation,
  displacedClaim
} from './client-download-handoff'

let claimant: ClientDownloadClaimant | null = null
const pending = new Map<string, Pending>()
// Handoffs have received all bytes. Waiting for a destination must not evict a streaming download.
const confirming = new Map<string, Pending>()
// Claimed transfers already handed over or dropped: their late chunks must never reach the workspace.
const settled = new BoundedMap<string, Pending['confirmation']>({ maxEntries: 256 })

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
  const taken = deliverClientDownload(entry.claim, download)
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

/** Resolves whether a claimant took the download as it began; `onSettled` runs once it is handed
 *  over or dropped, so the caller can stop watching the desktop's connection. */
export function beginClientDownload(
  transferId: string,
  start: ClientDownloadStart,
  onSettled: () => void = () => {}
): boolean {
  const key = keyOf(start.browserPageId, transferId)
  if (confirming.has(key)) {
    throw new Error(SETTLED_ERROR)
  }
  const next = start.agentDownload ? nextByPage.get(start.browserPageId) : undefined
  if (next) {
    nextByPage.delete(start.browserPageId)
    next.began()
  }
  const claim = next?.claim ?? claimant?.(start) ?? null
  if (!claim) {
    return false
  }
  const previous = pending.get(key)
  const displaced = displacedClaim(claim, previous, pending.values(), confirming.size)
  if (displaced) {
    void abortEntry(
      displaced,
      previous ? 'the download was replaced.' : 'too many downloads were waiting.'
    )
    if (previous) {
      settled.delete(key)
    }
  }
  pending.set(key, {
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
  })
  return true
}

export function releasePageClaims(pageId: string, generation?: number): void {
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
  if (settled.has(key) || confirming.has(key)) {
    throw new Error(SETTLED_ERROR)
  }
  const entry = pending.get(key)
  return entry ? serialize(entry, () => writeEntryChunk(entry, chunk, isCurrent)) : null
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
    return confirmBufferedDownload(claim, download, entry, isCurrent, retireEntry)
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
  reason = 'the download was canceled.',
  cancelHandoff = true
): boolean {
  const key = keyOf(browserPageId, transferId)
  const handoff = confirming.get(key)
  if (handoff) {
    // Older desktops automatically abort a final acknowledgement with no destination.
    if (!handoff.committing && (cancelHandoff || !handoff.confirmationPending)) {
      void abortEntry(handoff, reason)
    }
    return true
  }
  const entry = pending.get(key)
  if (!entry) {
    return settled.has(key)
  }
  void abortEntry(entry, reason)
  return true
}
