import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { ClientHostedBrowserCloseIntent } from '../../../../../shared/workspace-session/client-hosted-browser-close-intent'
import type { AppState } from '@/store/types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import {
  closeIntentReplayVerdict,
  isDurableClientHostedBrowserHandle,
  listClientHostedBrowserCloseIntents,
  mayRecordClientHostedBrowserCloseIntent,
  noteCloseIntentCatalogFingerprint,
  resetClientHostedBrowserCloseIntentProvenanceForTests,
  type PendingClientHostedBrowserClose
} from './client-hosted-browser-close-intents'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'

const REPLAY_TIMEOUT_MS = 15_000

/**
 * Invariant: a close intent belongs to the host that owned the page, proven by the catalog's
 * digest of its persistent E2EE key (`hostKeyFingerprint`). Revision numbers alone are not
 * cross-start proof: the in-memory continuation map is empty after a restart, so a rev-bound
 * row would drop a same-host rotation and a revision-less row would send to a replacement.
 * New rows carry the owner's digest; the verdict sends only when it equals the current
 * catalog digest, holds while the current digest is unknown (unresolved re-pair, send zero),
 * and drops on mismatch (replacement, never send). Rows without a digest are migration:
 * hold while unresolved, otherwise drop per terminal semantics, never send to a replacement.
 * In-memory revisions still cover same-process rotations for environments without digests.
 * Replay re-checks eligibility at dispatch (`beforeSend`) after the compatibility probe.
 */

/** A pairing-guard rejection: the send's pairing no longer names this environment. */
function isPairingGuardRejection(error: unknown): boolean {
  return hasRuntimeRpcErrorCode(error, 'runtime_environment_changed')
}

/** The replay lost eligibility after the compatibility probe; the intent must be kept unsent. */
class CloseReplayNotEligibleError extends Error {
  constructor() {
    super('Client-hosted browser close lost eligibility before dispatch')
    this.name = 'CloseReplayNotEligibleError'
  }
}

/**
 * Codes that mean the runtime has definitively forgotten the page rather than failed to answer.
 * `browser_no_tab` is included because a runtime with no browser session at all cannot be holding
 * this page either; anything else is a "not now" and the intent has to survive for the next try.
 */
const PAGE_UNKNOWN_CODES = ['browser_tab_not_found', 'browser_no_tab', 'selector_not_found']

/** True when a failed close means the runtime has definitively forgotten the page — nothing left
 *  to resurrect, so no intent should be recorded or kept. Anything else is a "not now". */
function isBrowserPageDefinitivelyGone(error: unknown): boolean {
  return PAGE_UNKNOWN_CODES.some((code) => hasRuntimeRpcErrorCode(error, code))
}

type ReplayStore = Pick<
  AppState,
  | 'runtimeStatusByEnvironmentId'
  | 'clientHostedBrowserCloseIntentsByEnvironment'
  | 'clearClientHostedBrowserCloseIntents'
> &
  Partial<Pick<AppState, 'runtimeEnvironments'>>
type ReadyReplay = {
  pairingRevision: number | undefined
  scheduled: Set<string>
  pending: ClientHostedBrowserCloseIntent[]
}
type EnvironmentCloses = {
  inFlight: number
  replaying: boolean
  ready?: ReadyReplay
}
const closesByEnvironment = new Map<string, EnvironmentCloses>()

function environmentCloses(environmentId: string): EnvironmentCloses {
  const closes = closesByEnvironment.get(environmentId) ?? { inFlight: 0, replaying: false }
  closesByEnvironment.set(environmentId, closes)
  return closes
}

function releaseEnvironmentCloses(environmentId: string, closes: EnvironmentCloses): void {
  if (closes.inFlight === 0 && !closes.replaying) {
    closesByEnvironment.delete(environmentId)
  }
}

function heldCloses(get: () => ReplayStore, environmentId: string) {
  return listClientHostedBrowserCloseIntents(
    get().clientHostedBrowserCloseIntentsByEnvironment,
    environmentId
  )
}

function catalogStateOf(get: () => ReplayStore): {
  runtimeEnvironments?: readonly { id: string; hostKeyFingerprint?: string }[]
} {
  return { runtimeEnvironments: get().runtimeEnvironments }
}

/** Test-only reset for the per-environment replay state. */
export function resetClientHostedBrowserCloseReplayForTests(): void {
  closesByEnvironment.clear()
  resetClientHostedBrowserCloseIntentProvenanceForTests()
}

/** Sleep can hand over an adopted page while the create's close is already in flight. */
export async function closeRemoteBrowserPageWithIntent<Result>(
  target: PendingClientHostedBrowserClose,
  readHandle: () => RemoteBrowserPageHandle | undefined,
  get: () => ReplayStore & Pick<AppState, 'recordClientHostedBrowserCloseIntents'>,
  close: () => Promise<Result>
): Promise<Result> {
  const { environmentId, worktreeId, browserPageId } = target
  const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
  const closes = environmentCloses(environmentId)
  const readyAtSend = closes.ready
  closes.inFlight += 1
  try {
    return await close()
  } catch (error) {
    const handle = readHandle()
    // The owner that held the page: an explicit revision survives a re-pair that lands before
    // this catch runs, while a legacy caller without one falls back to the entry revision.
    // The digest is the only cross-start proof; it is never derived here so a replacement
    // during the close cannot lend its identity to the recorded row.
    const ownerRevision = target.pairingRevision ?? pairingRevision
    const ownerHostKey = target.hostKeyFingerprint
    const mayRecordByIdentity = mayRecordClientHostedBrowserCloseIntent({
      environmentId,
      ownerRevision,
      ownerHostKey,
      entryRevision: pairingRevision,
      catalog: catalogStateOf(get),
      isPairingGuardRejection: isPairingGuardRejection(error)
    })
    if (
      handle &&
      isDurableClientHostedBrowserHandle(handle) &&
      !isBrowserPageDefinitivelyGone(error) &&
      mayRecordByIdentity
    ) {
      get().recordClientHostedBrowserCloseIntents([
        {
          environmentId,
          worktreeId,
          browserPageId,
          ...(ownerRevision !== undefined ? { pairingRevision: ownerRevision } : {}),
          ...(ownerHostKey ? { hostKeyFingerprint: ownerHostKey } : {})
        }
      ])
      const ready = closes.ready
      if (ready && ready !== readyAtSend) {
        // A reconnect that has already run its replay pass must see the late intent.
        scheduleReplay(
          environmentId,
          closes,
          ready,
          heldCloses(get, environmentId).filter(
            (intent) => intent.worktreeId === worktreeId && intent.browserPageId === browserPageId
          ),
          get
        )
      }
    }
    throw error
  } finally {
    closes.inFlight -= 1
    releaseEnvironmentCloses(environmentId, closes)
  }
}

/** Called when a status snapshot regains verified contact or a legacy status probe succeeds. */
export function replayClientHostedBrowserCloseIntents(
  environmentId: string,
  get: () => ReplayStore
): void {
  const intents = heldCloses(get, environmentId)
  if (!environmentId || (intents.length === 0 && !closesByEnvironment.has(environmentId))) {
    return
  }
  const status = get().runtimeStatusByEnvironmentId.get(environmentId)
  if (!status?.status) {
    return
  }
  const closes = environmentCloses(environmentId)
  const ready: ReadyReplay = {
    pairingRevision:
      status.snapshot?.pairingRevision ?? getRuntimeEnvironmentRevision(environmentId),
    scheduled: new Set(),
    pending: []
  }
  // Supersede queued work from the previous connection while letting the current RPC settle.
  closes.ready = ready
  scheduleReplay(environmentId, closes, ready, intents, get)
}

function scheduleReplay(
  environmentId: string,
  closes: EnvironmentCloses,
  ready: ReadyReplay,
  intents: readonly ClientHostedBrowserCloseIntent[],
  get: () => ReplayStore
): void {
  for (const intent of intents) {
    if (!ready.scheduled.has(intent.browserPageId)) {
      ready.scheduled.add(intent.browserPageId)
      ready.pending.push(intent)
    }
  }
  if (!closes.replaying && ready.pending.length > 0) {
    closes.replaying = true
    void drainReplays(environmentId, closes, get)
  }
}

/** Re-checks replay eligibility at actual dispatch, after the async compatibility probe. */
function assertCloseReplayEligible(
  environmentId: string,
  intent: ClientHostedBrowserCloseIntent,
  ready: ReadyReplay,
  get: () => ReplayStore
): void {
  const status = get().runtimeStatusByEnvironmentId.get(environmentId)
  const snapshotRevision =
    status?.snapshot?.pairingRevision ?? getRuntimeEnvironmentRevision(environmentId)
  if (
    !status?.status ||
    snapshotRevision !== ready.pairingRevision ||
    !heldCloses(get, environmentId).includes(intent) ||
    closeIntentReplayVerdict(environmentId, intent, snapshotRevision, catalogStateOf(get)) !==
      'send'
  ) {
    throw new CloseReplayNotEligibleError()
  }
}

/**
 * After the catalog proves a same-host rotation, replay held closes without waiting for
 * another disconnect. Ready may arrive before the host key lands; the proof is what makes
 * the queued row sendable again. A first verified identity completion at an unchanged
 * revision carries no rotation, so a fingerprint transition re-opens held rows too;
 * dispatch re-checks ownership, dropping mismatches without sending.
 */
export function reconcileClientHostedBrowserCloseIntentsWithCatalog(
  get: () => ReplayStore,
  catalog: { sameHost: readonly { id: string }[] }
): void {
  const sameHostIds = new Set(catalog.sameHost.map(({ id }) => id))
  const heldByEnvironment = get().clientHostedBrowserCloseIntentsByEnvironment ?? {}
  for (const environmentId of Object.keys(heldByEnvironment)) {
    if (heldByEnvironment[environmentId].length === 0) {
      continue
    }
    const proved = noteCloseIntentCatalogFingerprint(environmentId, catalogStateOf(get))
    if (sameHostIds.has(environmentId) || proved) {
      replayClientHostedBrowserCloseIntents(environmentId, get)
    }
  }
}

async function drainReplays(
  environmentId: string,
  closes: EnvironmentCloses,
  get: () => ReplayStore
): Promise<void> {
  try {
    while (closes.ready) {
      const ready = closes.ready
      const { pairingRevision, pending } = ready
      const intent = pending.shift()
      if (!intent) {
        break
      }
      const status = get().runtimeStatusByEnvironmentId.get(environmentId)
      const snapshotRevision =
        status?.snapshot?.pairingRevision ?? getRuntimeEnvironmentRevision(environmentId)
      if (
        !status?.status ||
        snapshotRevision !== pairingRevision ||
        !heldCloses(get, environmentId).includes(intent)
      ) {
        continue
      }
      const verdict = closeIntentReplayVerdict(
        environmentId,
        intent,
        snapshotRevision,
        catalogStateOf(get)
      )
      if (verdict === 'hold') {
        continue
      }
      if (verdict === 'drop') {
        get().clearClientHostedBrowserCloseIntents(environmentId, [intent.browserPageId])
        continue
      }
      try {
        await callRuntimeRpc(
          { kind: 'environment', environmentId },
          'browser.tabClose',
          {
            worktree: toRuntimeWorktreeSelector(intent.worktreeId),
            page: intent.browserPageId
          },
          {
            timeoutMs: REPLAY_TIMEOUT_MS,
            expectedEnvironmentPairingRevision: pairingRevision,
            // The probe above awaited compatibility; the host may have dropped since.
            beforeSend: () => assertCloseReplayEligible(environmentId, intent, ready, get)
          }
        )
      } catch (error) {
        if (error instanceof CloseReplayNotEligibleError) {
          // A row cleared during the probe only invalidates itself; keep other work.
          if (!heldCloses(get, environmentId).includes(intent)) {
            continue
          }
          const current = get().runtimeStatusByEnvironmentId.get(environmentId)
          const currentRevision =
            current?.snapshot?.pairingRevision ?? getRuntimeEnvironmentRevision(environmentId)
          if (!current?.status || currentRevision !== ready.pairingRevision) {
            break
          }
          if (
            closeIntentReplayVerdict(
              environmentId,
              intent,
              currentRevision,
              catalogStateOf(get)
            ) === 'drop'
          ) {
            get().clearClientHostedBrowserCloseIntents(environmentId, [intent.browserPageId])
          }
          continue
        }
        if (!isBrowserPageDefinitivelyGone(error)) {
          console.warn(
            '[client-hosted-browser] deferred replaying a close for',
            intent.browserPageId,
            error
          )
          continue
        }
      }
      if (heldCloses(get, environmentId).includes(intent)) {
        get().clearClientHostedBrowserCloseIntents(environmentId, [intent.browserPageId])
      }
    }
    get().clearClientHostedBrowserCloseIntents(environmentId, [])
  } finally {
    closes.replaying = false
    releaseEnvironmentCloses(environmentId, closes)
  }
}
