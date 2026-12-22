// A paired desktop's download that a feature claims when it begins (the desktop says which page and
// document started it). Claimed bytes go only to that feature (buffered for small secrets or
// streamed straight to its sink), never to the workspace; anything unclaimed takes the ordinary path.

export type ClientDownloadStart = {
  browserPageId: string
  workspaceId: string
  pageHostGeneration: number
  filename: string
  documentUrl: string
  /** An agent's `download` on the page asked for it (the desktop marks it). */
  agentDownload?: boolean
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
  /** The final write is acknowledged only once `take` finishes, and fails the download if it throws. */
  confirmsTake?: boolean
}

export type BufferedClientDownloadClaim = ClientDownloadClaimBase & {
  /** A provisional destination can refuse the handoff while it is still cancelable. */
  confirm?: () => Promise<string | null>
  /** Receives the whole download, or why it never arrived; called exactly once. */
  take(download: { bytes: Buffer } | { reason: string }): Promise<void>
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
  retired: boolean
  handedOver: boolean
  operations: Promise<void>
  onSettled: () => void
}

// A desktop that begins and then vanishes must not hold memory forever.
const MAX_PENDING = 16

let claimant: ClientDownloadClaimant | null = null
const pending = new Map<string, Pending>()
// Claimed transfers already handed over or dropped: their late chunks must never reach the workspace.
const settled = new Set<string>()
const MAX_SETTLED = 256

export function setClientDownloadClaimant(next: ClientDownloadClaimant | null): void {
  claimant = next
}

type NextPageClaim = { claim: ClientDownloadClaim; began: () => void }
// An agent's `download --path`: the page's next download, before any other claimant sees it.
const nextByPage = new Map<string, NextPageClaim>()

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

const SETTLED_ERROR = 'browser_client_download_transfer_settled'

type ClaimOutcome = Parameters<ClientDownloadClaim['take']>[0]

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
  entry.onSettled()
  settled.add(entry.key)
  if (settled.size > MAX_SETTLED) {
    const [oldest] = settled
    settled.delete(oldest)
  }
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
  const next = start.agentDownload ? nextByPage.get(start.browserPageId) : undefined
  if (next) {
    nextByPage.delete(start.browserPageId)
    next.began()
  }
  const claim = next?.claim ?? claimant?.(start) ?? null
  if (!claim) {
    return false
  }
  const key = keyOf(start.browserPageId, transferId)
  const previous = pending.get(key)
  if (previous) {
    void abortEntry(previous, 'the download was replaced.')
    settled.delete(key)
  } else if (pending.size >= MAX_PENDING) {
    const oldest = pending.values().next().value
    if (oldest) {
      void abortEntry(oldest, 'the download was dropped while too many were waiting.')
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

type Chunk = { pageHostGeneration: number; contentBase64: string; offset: number; final: boolean }

/** null when the transfer wasn't claimed; otherwise the write's acknowledgement. */
export async function writeClaimedClientDownload(
  chunk: Chunk & { browserPageId: string; transferId: string },
  isCurrent?: () => boolean
): Promise<{ workspaceRelativePath?: string } | null> {
  const key = keyOf(chunk.browserPageId, chunk.transferId)
  if (settled.has(key)) {
    throw new Error(SETTLED_ERROR)
  }
  const entry = pending.get(key)
  return entry ? serialize(entry, () => writeEntryChunk(entry, chunk, isCurrent)) : null
}

async function finish(
  entry: Pending,
  download: ClaimOutcome
): Promise<{ workspaceRelativePath: string }> {
  const taken = handOver(entry, download)
  if (entry.claim.confirmsTake) {
    await taken
  }
  return { workspaceRelativePath: entry.claim.label }
}

async function writeEntryChunk(
  entry: Pending,
  chunk: Chunk,
  isCurrent?: () => boolean
): Promise<{ workspaceRelativePath?: string }> {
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
  if (chunk.final && 'confirm' in entry.claim && entry.claim.confirm) {
    const refusal = await entry.claim.confirm().catch(() => 'Download failed.')
    assertLive(entry)
    if (refusal || isCurrent?.() === false) {
      const reason = refusal ?? 'the page closed before the download finished.'
      void handOver(entry, { reason })
      throw new Error(reason)
    }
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
      ? finish(entry, { reason: 'the file is too large to be what was expected.' })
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
    return finish(entry, { bytes: chunks.length === 1 ? chunks[0] : Buffer.concat(chunks) })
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
  const entry = pending.get(key)
  if (!entry) {
    return settled.has(key)
  }
  void abortEntry(entry, reason)
  return true
}
