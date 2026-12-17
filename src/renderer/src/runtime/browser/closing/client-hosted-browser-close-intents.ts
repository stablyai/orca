import {
  CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS,
  MAX_CLIENT_HOSTED_BROWSER_CLOSE_INTENTS,
  type ClientHostedBrowserCloseIntent
} from '../../../../../shared/workspace-session/client-hosted-browser-close-intent'
import type { AppState } from '@/store/types'
import {
  getRuntimeEnvironmentRevision,
  isRuntimeEnvironmentContinuationPending,
  isRuntimeEnvironmentContinuationUnresolved,
  resolveContinuedRuntimeEnvironmentRevision
} from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  appendEnvironmentCloseIntents,
  removeEnvironmentCloseIntents,
  type EnvironmentCloseIntentList
} from '../../web-session-tabs-sync/close-intents/environment-close-intent-list'

export type ClientHostedBrowserCloseIntentsByEnvironment = Record<
  string,
  ClientHostedBrowserCloseIntent[]
>

type CloseIntentState = Pick<
  AppState,
  'browserPagesByWorkspace' | 'remoteBrowserPageHandlesByPageId'
>

export type PendingClientHostedBrowserClose = {
  environmentId: string
  browserPageId: string
  worktreeId: string
  /** The pairing that owned the page; a re-paired host must never receive its close. */
  pairingRevision?: number
  /** Digest of the owner's persistent host key; the only cross-start proof. */
  hostKeyFingerprint?: string
}

type CloseIntentCatalogState = {
  runtimeEnvironments?: readonly { id: string; hostKeyFingerprint?: string }[]
}

/** The catalog's digest for this environment, when the pairing handshake proved one. */
export function hostKeyFingerprintForEnvironment(
  state: CloseIntentCatalogState,
  environmentId: string
): string | undefined {
  const fingerprint = state.runtimeEnvironments?.find(
    (environment) => environment.id === environmentId
  )?.hostKeyFingerprint
  return fingerprint && fingerprint.length > 0 ? fingerprint : undefined
}

/**
 * Whether an unheard close of this page would resurrect it — the qualification for a durable
 * intent. Only client-hosted pages qualify: a server-placed page dies with the runtime that ran
 * it, so there is nothing left to resurrect; a staged handle names a page the host never minted,
 * so replaying a close at it would be answered as unknown forever.
 */
export function isDurableClientHostedBrowserHandle(handle: {
  environmentId?: string
  staged?: boolean
  placement?: { kind?: string } | null
  restoredClientHosted?: boolean
}): boolean {
  return (
    (handle.environmentId?.trim().length ?? 0) > 0 &&
    handle.staged !== true &&
    (handle.placement?.kind === 'client' || handle.restoredClientHosted === true)
  )
}

/**
 * The client-hosted pages a workspace close leaves unaccounted for on their host.
 *
 * Only client-hosted pages qualify: a server-placed page dies with the runtime that ran it, so
 * there is nothing left to resurrect and nothing to tell the host about. A client-hosted page is
 * the opposite -- the runtime persists its record precisely so it survives, which is what makes an
 * unheard close a resurrection rather than a lost message.
 */
export function collectPendingClientHostedBrowserCloses(
  state: CloseIntentState & CloseIntentCatalogState,
  args: { workspaceId: string; worktreeId: string; environmentIds: readonly string[] }
): PendingClientHostedBrowserClose[] {
  const environmentIds = new Set(args.environmentIds.filter((id) => id.length > 0))
  if (environmentIds.size === 0) {
    return []
  }
  return (state.browserPagesByWorkspace[args.workspaceId] ?? []).flatMap((page) => {
    const handle = state.remoteBrowserPageHandlesByPageId[page.id]
    const environmentId = handle?.environmentId?.trim()
    if (
      !handle ||
      !environmentId ||
      !environmentIds.has(environmentId) ||
      !isDurableClientHostedBrowserHandle(handle)
    ) {
      return []
    }
    const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
    const hostKeyFingerprint = hostKeyFingerprintForEnvironment(state, environmentId)
    return [
      {
        environmentId,
        browserPageId: handle.remotePageId,
        worktreeId: args.worktreeId,
        ...(pairingRevision !== undefined ? { pairingRevision } : {}),
        ...(hostKeyFingerprint ? { hostKeyFingerprint } : {})
      }
    ]
  })
}

const BROWSER_CLOSE_INTENT_LIST: EnvironmentCloseIntentList<ClientHostedBrowserCloseIntent> = {
  keyOf: (intent) => intent.browserPageId,
  maxPerEnvironment: MAX_CLIENT_HOSTED_BROWSER_CLOSE_INTENTS,
  maxAgeMs: CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS
}

/**
 * The exact intent objects this process created and retained via
 * `recordClientHostedBrowserCloseIntents`. Identity (not an environment+page
 * key) is the provenance: a hydrated disk row is a different object and never
 * joins, so it cannot inherit trust by key association, and a scoped-hydration
 * swap cannot reuse a previous live row's standing. Fingerprint-less rows
 * without membership are legacy and fail closed, since revision equality alone
 * cannot prove the current pairing owned them.
 */
let trustedCloseIntents = new WeakSet<ClientHostedBrowserCloseIntent>()

function isTrustedCloseIntent(intent: ClientHostedBrowserCloseIntent): boolean {
  return trustedCloseIntents.has(intent)
}

/** Test-only reset for process-local close-intent provenance. */
export function resetClientHostedBrowserCloseIntentProvenanceForTests(): void {
  trustedCloseIntents = new WeakSet()
  lastCatalogFingerprintByEnvironment.clear()
}

// Last catalog fingerprint seen per environment. A first verified identity completion
// (unknown to known, or changed) at an unchanged revision carries no sameHost rotation,
// so it is the evidence event that re-opens held rows.
const lastCatalogFingerprintByEnvironment = new Map<string, string | undefined>()

/** Records this catalog publication; true when it newly proves the environment's identity. */
export function noteCloseIntentCatalogFingerprint(
  environmentId: string,
  catalog: CloseIntentCatalogState
): boolean {
  const fingerprint = hostKeyFingerprintForEnvironment(catalog, environmentId)
  const previous = lastCatalogFingerprintByEnvironment.get(environmentId)
  lastCatalogFingerprintByEnvironment.set(environmentId, fingerprint)
  return fingerprint !== undefined && previous !== fingerprint
}

/** Adds closes to the durable map, newest last, bounded per environment. Returns null if unchanged. */
export function recordClientHostedBrowserCloseIntents(
  current: ClientHostedBrowserCloseIntentsByEnvironment,
  closes: readonly PendingClientHostedBrowserClose[],
  now: number
): ClientHostedBrowserCloseIntentsByEnvironment | null {
  // A trusted new close safely replaces a duplicate untrusted (hydrated) row;
  // the old row is dropped, never authorized by association.
  let base = current
  for (const close of closes) {
    const held = (base[close.environmentId] ?? []).find(
      (intent) => BROWSER_CLOSE_INTENT_LIST.keyOf(intent) === close.browserPageId
    )
    if (held && !isTrustedCloseIntent(held)) {
      const next = removeEnvironmentCloseIntents(BROWSER_CLOSE_INTENT_LIST, base, {
        environmentId: close.environmentId,
        keys: [close.browserPageId],
        now
      })
      if (next !== null) {
        base = next
      }
    }
  }
  const additions = closes.map((close) => ({
    environmentId: close.environmentId,
    intent: {
      browserPageId: close.browserPageId,
      worktreeId: close.worktreeId,
      closedAt: now,
      ...(close.pairingRevision !== undefined ? { pairingRevision: close.pairingRevision } : {}),
      ...(close.hostKeyFingerprint ? { hostKeyFingerprint: close.hostKeyFingerprint } : {})
    }
  }))
  const next = appendEnvironmentCloseIntents(BROWSER_CLOSE_INTENT_LIST, base, additions)
  if (next === null) {
    return base !== current ? base : null
  }
  // Trust binds to the exact retained objects: dedupe-skipped attempts join nothing.
  for (const { environmentId, intent } of additions) {
    if ((next[environmentId] ?? []).includes(intent)) {
      trustedCloseIntents.add(intent)
    }
  }
  return next
}

/** Drops the named pages plus anything older than the give-up bound. Returns null if unchanged. */
export function clearClientHostedBrowserCloseIntents(
  current: ClientHostedBrowserCloseIntentsByEnvironment,
  args: { environmentId: string; browserPageIds: readonly string[]; now: number }
): ClientHostedBrowserCloseIntentsByEnvironment | null {
  return removeEnvironmentCloseIntents(BROWSER_CLOSE_INTENT_LIST, current, {
    environmentId: args.environmentId,
    keys: args.browserPageIds,
    now: args.now
  })
}

export function listClientHostedBrowserCloseIntents(
  // Status refresh replays fire-and-forget; unmaterialized maps must mean no intents, not an unhandled rejection.
  current: ClientHostedBrowserCloseIntentsByEnvironment | undefined,
  environmentId: string
): readonly ClientHostedBrowserCloseIntent[] {
  return current?.[environmentId] ?? []
}

/**
 * Whether this intent may be sent to the host behind `snapshotRevision`.
 * Fingerprint-less rows need exact-object provenance to send: a hydrated
 * legacy row carries no owner evidence, so revision equality (or registry
 * absence) alone never authorizes it. Failing closed can leave a resurrected
 * tab behind; without a digest the owner is unprovable, so that is accepted.
 */
export function closeIntentReplayVerdict(
  environmentId: string,
  intent: ClientHostedBrowserCloseIntent,
  snapshotRevision: number | undefined,
  catalog: CloseIntentCatalogState
): 'send' | 'hold' | 'drop' {
  const ownerKey = intent.hostKeyFingerprint
  const currentKey = hostKeyFingerprintForEnvironment(catalog, environmentId)
  if (ownerKey !== undefined && currentKey !== undefined) {
    return ownerKey === currentKey ? 'send' : 'drop'
  }
  if (ownerKey !== undefined) {
    return 'hold'
  }
  if (isRuntimeEnvironmentContinuationUnresolved(environmentId)) {
    return 'hold'
  }
  const ownerRevision = intent.pairingRevision
  if (ownerRevision === undefined) {
    const currentRevision = getRuntimeEnvironmentRevision(environmentId)
    return currentRevision === undefined && currentKey === undefined && isTrustedCloseIntent(intent)
      ? 'send'
      : 'drop'
  }
  if (isRuntimeEnvironmentContinuationPending(environmentId, ownerRevision)) {
    return 'hold'
  }
  return resolveContinuedRuntimeEnvironmentRevision(environmentId, ownerRevision) ===
    snapshotRevision && isTrustedCloseIntent(intent)
    ? 'send'
    : 'drop'
}

/** Whether a failed close may be recorded under the owner's identity. */
export function mayRecordClientHostedBrowserCloseIntent(args: {
  environmentId: string
  ownerRevision?: number
  ownerHostKey?: string
  entryRevision?: number
  catalog: CloseIntentCatalogState
  isPairingGuardRejection: boolean
}): boolean {
  const currentRevision = getRuntimeEnvironmentRevision(args.environmentId)
  const currentHostKey = hostKeyFingerprintForEnvironment(args.catalog, args.environmentId)
  if (args.ownerHostKey !== undefined && currentHostKey !== undefined) {
    return args.ownerHostKey === currentHostKey
  }
  if (args.ownerHostKey !== undefined) {
    return true
  }
  if (isRuntimeEnvironmentContinuationUnresolved(args.environmentId)) {
    return true
  }
  const ownerContinued =
    args.ownerRevision !== undefined &&
    (resolveContinuedRuntimeEnvironmentRevision(args.environmentId, args.ownerRevision) ===
      currentRevision ||
      isRuntimeEnvironmentContinuationPending(args.environmentId, args.ownerRevision))
  if (args.isPairingGuardRejection) {
    return ownerContinued
  }
  if (args.ownerRevision === undefined) {
    return args.entryRevision === undefined || args.entryRevision === currentRevision
  }
  return ownerContinued
}
