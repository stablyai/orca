import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

export const CLIENT_DOWNLOAD_LIMIT = 16

export type ClientDownloadStart = {
  browserPageId: string
  workspaceId: string
  pageHostGeneration: number
  filename: string
  documentUrl: string
  /** An agent's `download` on the page asked for it (the desktop marks it). */
  agentDownload?: boolean
}

export type PrepareClaim = (start: ClientDownloadStart) =>
  | {
      load(): Promise<boolean>
      current(): boolean
      dispose(): void
    }
  | undefined

export type ClientDownloadClaimant = (start: ClientDownloadStart) => ClientDownloadClaim | null

export type ClientDownloadSink = {
  write(chunk: Buffer): Promise<void>
  commit(isCurrent: () => boolean): Promise<boolean>
  abort(): Promise<void>
}

export type Pending = {
  key: string
  start: ClientDownloadStart
  claim: ClientDownloadClaim
  chunks: Buffer[]
  sink: ClientDownloadSink | null
  received: number
  tooLarge: boolean
  canceled: boolean
  committing?: boolean
  confirmationPending?: boolean
  retired: boolean
  handedOver: boolean
  operations: Promise<void>
  onSettled: () => void
}

type ClientDownloadClaimBase = {
  maxBytes: number
  /** Shown on the desktop as where the download went. */
  label: string
  /** Only report success after `take` finishes. */
  confirmsTake?: boolean
}

type BufferedClientDownloadClaim = ClientDownloadClaimBase & {
  /** Check current before committing a confirmed download, even after a slow handoff. */
  take(
    download: { bytes: Buffer } | { reason: string },
    current?: () => boolean,
    beginCommit?: () => void
  ): Promise<void>
}

type StreamingClientDownloadClaim = ClientDownloadClaimBase & {
  /** Streams chunks into a sink instead of buffering up to maxBytes in memory. */
  openSink(): Promise<ClientDownloadSink>
  /** Called once after commit, save error, or abort/disconnect. */
  take(download: { committed: true } | { error: unknown } | { reason: string }): Promise<void>
}

export type ClientDownloadClaim = BufferedClientDownloadClaim | StreamingClientDownloadClaim

export type ClaimOutcome = Parameters<ClientDownloadClaim['take']>[0]
export type WriteResult = {
  workspaceRelativePath?: string
  confirmationPending?: true
  canceled?: true
}

export function needsConfirmation(
  claim: ClientDownloadClaim
): claim is BufferedClientDownloadClaim {
  return claim.confirmsTake === true && !('openSink' in claim)
}

// A claimed key needs its slot before upload. Keep ordinary transfers on their own budget.
export function displacedClaim(
  claim: ClientDownloadClaim,
  previous: Pending | undefined,
  pending: Iterable<Pending>,
  confirmations: number
): Pending | undefined {
  const buffered = needsConfirmation(claim)
  let count = buffered ? confirmations : 0
  let oldest: Pending | undefined
  for (const entry of pending) {
    if (entry !== previous && needsConfirmation(entry.claim) === buffered) {
      count++
      oldest ??= entry
    }
  }
  if (count < CLIENT_DOWNLOAD_LIMIT) {
    return previous
  }
  if (buffered) {
    throw new Error('browser_client_download_busy')
  }
  return oldest
}

export async function deliverClientDownload(
  claim: ClientDownloadClaim,
  download: ClaimOutcome
): Promise<void> {
  if ('reason' in download) {
    await claim.take(download)
  } else if ('openSink' in claim) {
    if (!('bytes' in download)) {
      await claim.take(download)
    }
  } else if ('bytes' in download) {
    await claim.take(download)
  }
}

export async function confirmBufferedDownload(
  claim: BufferedClientDownloadClaim,
  download: Parameters<BufferedClientDownloadClaim['take']>[0],
  entry: Pending,
  isCurrent: (() => boolean) | undefined,
  retire: (entry: Pending) => void
): Promise<WriteResult> {
  const current = () => !entry.canceled && isCurrent?.() !== false
  const take = async () => {
    try {
      await claim.take(download, current, () => {
        entry.committing = true
      })
      return true
    } catch {
      return false
    } finally {
      retire(entry)
    }
  }
  // Only bound the reply. A 30 s transport timeout tears down the desktop's shared lease.
  const confirmed = await withTimeout(take(), 5_000, null)
  if (confirmed === null) {
    entry.confirmationPending = true
    return { confirmationPending: true }
  }
  if (!confirmed) {
    if (!entry.committing && !current()) {
      return { canceled: true }
    }
    throw new Error('browser_client_download_refused')
  }
  return { workspaceRelativePath: claim.label }
}
