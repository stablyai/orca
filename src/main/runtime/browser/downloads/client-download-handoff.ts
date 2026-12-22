import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

export type ClientDownloadStart = {
  browserPageId: string
  workspaceId: string
  pageHostGeneration: number
  filename: string
  documentUrl: string
  /** An agent's `download` on the page asked for it (the desktop marks it). */
  agentDownload?: boolean
}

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
  take(download: { bytes: Buffer } | { reason: string }, current?: () => boolean): Promise<void>
}

type StreamingClientDownloadClaim = ClientDownloadClaimBase & {
  /** Streams chunks into a sink instead of buffering up to maxBytes in memory. */
  openSink(): Promise<ClientDownloadSink>
  /** Called once after commit, save error, or abort/disconnect. */
  take(download: { committed: true } | { error: unknown } | { reason: string }): Promise<void>
}

export type ClientDownloadClaim = BufferedClientDownloadClaim | StreamingClientDownloadClaim

export type ClaimOutcome = Parameters<ClientDownloadClaim['take']>[0]
export type WriteResult = { workspaceRelativePath?: string; confirmationPending?: true }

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
  current: () => boolean,
  retire: () => void
): Promise<WriteResult> {
  const take = async () => {
    try {
      await claim.take(download, current)
      return true
    } catch {
      return false
    } finally {
      retire()
    }
  }
  // Only bound the reply. A 30 s transport timeout tears down the desktop's shared lease.
  const confirmed = await withTimeout(take(), 5_000, null)
  if (confirmed === null) {
    return { confirmationPending: true }
  }
  if (!confirmed) {
    throw new Error('browser_client_download_refused')
  }
  return { workspaceRelativePath: claim.label }
}
