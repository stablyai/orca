import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import {
  capturePairedHookTrustPairing,
  isPairedRuntimeHostId,
  readPairedHostOrcaHookTrust,
  type PairedHookTrustPairing
} from './remote-orca-hook-trust'

const HOOK_SKIPPED_WARNING_TOAST_MS = 15_000

// Serialize the singleton modal callback so overlapping worktree actions cannot replace it.
let trustPromptChain: Promise<unknown> = Promise.resolve()

let readSavedTrust: (() => Promise<void>) | null = null

/** For a window whose store does not follow the saved approvals: `read` runs before each decision. */
export function readTrustBeforeEachPrompt(read: () => Promise<void>): void {
  readSavedTrust = read
}

export function enqueueTrustPrompt<T>(task: () => Promise<T>): Promise<T> {
  const run = (): Promise<T> => (readSavedTrust ? readSavedTrust().then(task) : task())
  const next = trustPromptChain.then(run, run)
  trustPromptChain = next.catch(() => undefined)
  return next
}

export function showHookSkippedWarningToast(args: {
  id?: string
  message: string
  description?: string
  action?: { label: string; onClick: () => void }
  secondaryAction?: { label: string; onClick: () => void }
}): void {
  toast.warning(args.message, {
    duration: HOOK_SKIPPED_WARNING_TOAST_MS,
    ...(args.id ? { id: args.id } : {}),
    ...(args.description ? { description: args.description } : {}),
    ...(args.action ? { action: args.action } : {}),
    ...(args.secondaryAction ? { cancel: args.secondaryAction } : {})
  })
}

export function showOrcaYamlReviewInspectionError(): void {
  toast.error(
    translate('worktree.archiveTrust.inspectionFailed', "Couldn't load orca.yaml for approval."),
    {
      description: translate(
        'worktree.archiveTrust.inspectionFailedDescription',
        'Check that the repository host is reachable and orca.yaml is valid, then try again.'
      )
    }
  )
}

export const HOOK_TRUST_ABORTED = Symbol('hook-trust-aborted')

export function raceHookTrustAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T | typeof HOOK_TRUST_ABORTED> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    promise.catch(() => undefined)
    return Promise.resolve(HOOK_TRUST_ABORTED)
  }
  return new Promise<T | typeof HOOK_TRUST_ABORTED>((resolve, reject) => {
    const onAbort = (): void => {
      promise.catch(() => undefined)
      resolve(HOOK_TRUST_ABORTED)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

export async function readPairedTrustSnapshot(
  hostId: ExecutionHostId | undefined,
  signal?: AbortSignal,
  isCancelled: () => boolean = () => false,
  preCapturedPairing?: PairedHookTrustPairing | null
): Promise<
  | { status: 'local' }
  | { status: 'ok'; trust: PersistedTrustedOrcaHooks; pairing: PairedHookTrustPairing }
  | { status: 'cancelled' }
  | { status: 'failed' }
> {
  if (!isPairedRuntimeHostId(hostId)) {
    return { status: 'local' }
  }
  const pairing = preCapturedPairing ?? capturePairedHookTrustPairing(hostId)
  if (!pairing || !pairing.isCurrent()) {
    return { status: 'failed' }
  }
  try {
    const remoteTrust = await raceHookTrustAbort(
      readPairedHostOrcaHookTrust(hostId, { signal, pairing }),
      signal
    )
    if (remoteTrust === HOOK_TRUST_ABORTED || isCancelled() || signal?.aborted) {
      return { status: 'cancelled' }
    }
    return pairing.isCurrent()
      ? { status: 'ok', trust: remoteTrust ?? {}, pairing }
      : { status: 'failed' }
  } catch {
    return { status: 'failed' }
  }
}
