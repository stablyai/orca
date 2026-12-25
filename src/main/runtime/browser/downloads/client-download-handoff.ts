import type { BrowserClientFileChannelWriteResult } from '../../../../shared/browser/client-hosting/browser-client-file-channel-protocol'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

export const CLIENT_DOWNLOAD_LIMIT = 16
export const SETTLED_ERROR = 'browser_client_download_transfer_settled'

export type ClientDownloadStart = {
  browserPageId: string
  workspaceId: string
  pageHostGeneration: number
  filename: string
  documentUrl: string
  /** An agent's `download` on the page asked for it (the desktop marks it). */
  agentDownload?: boolean
  confirmationOwner?: string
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
  confirmation?: { generation: number; owner?: string } & PromiseWithResolvers<WriteResult | false>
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
    beginCommit?: () => void,
    settled?: Promise<unknown>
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
export type WriteResult = Omit<BrowserClientFileChannelWriteResult, 'accepted'>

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
    return undefined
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
      retire(entry)
    }
  }
  const { pageHostGeneration: generation, confirmationOwner: owner } = entry.start
  entry.confirmation = { generation, owner, ...Promise.withResolvers<WriteResult | false>() }
  void take().then(entry.confirmation.resolve, entry.confirmation.reject)
  const reply = await readConfirmation(entry.confirmation, generation, owner)
  entry.confirmationPending = reply.confirmationPending
  return reply
}

// Bound each reply so a slow save cannot time out the desktop's shared lease.
export async function readConfirmation(
  confirmation: Pending['confirmation'],
  generation: number,
  owner?: string
): Promise<WriteResult> {
  if (!confirmation || confirmation.generation !== generation || confirmation.owner !== owner) {
    throw new Error(SETTLED_ERROR)
  }
  const result = await withTimeout(confirmation.promise, 5_000, null)
  if (result === false) {
    throw new Error('browser_client_download_refused')
  }
  return result ?? { confirmationPending: true, canCheckConfirmation: true }
}
