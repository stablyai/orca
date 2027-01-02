import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { getProviderSessionClaimKey } from '#shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { dispatchHibernatedAgentWake } from '../../agent-session/resume/hibernated-agent-wake-owners'
import type { ResumeSleepingAgentSessionsOptions } from '../../agent-session/resume/sleeping-agent-session-launch'
import type { WorktreeAgentActivationOutcome } from './worktree-agent-activation-gate'
import { resolveActivationPtyListScope } from './worktree-activation-pty-inventory'

type Wake = ResumeSleepingAgentSessionsOptions
export type MobileWake = Pick<Wake, 'onSessionLaunched' | 'skipClaimKeys'> & {
  requestedRecords: readonly SleepingAgentSessionRecord[]
  placedClaims: ReadonlyMap<string, string>
}
type PendingWake = Pick<MobileWake, 'skipClaimKeys' | 'onSessionLaunched'> & {
  claims: ReadonlyMap<string, string>
  placedClaims: Map<string, string>
  readers: Set<Activation>
  release: () => void
}
type Activation = {
  connectionId: string | null
  gate: Promise<WorktreeAgentActivationOutcome>
  desktopRequested: boolean
  wake?: PendingWake
  hasFreshClaims: boolean
}

const inFlight = new Map<string, Activation>()
const pendingWakes = new Map<string, PendingWake>()

// Provider heartbeats replace the record object. Keep a wake only while the
// same pane still represents the requested conversation on its original host.
function rememberWake(
  owner: string,
  { requestedRecords, onSessionLaunched, skipClaimKeys, placedClaims: placed }: MobileWake
) {
  pendingWakes.get(owner)?.release()
  const claims = new Map(
    requestedRecords.map((record) => [record.paneKey, getProviderSessionClaimKey(record)] as const)
  )
  const placedClaims = new Map(placed)
  const pruneClaims = () => {
    const current = useAppStore.getState().sleepingAgentSessionsByPaneKey
    for (const group of [claims, placedClaims]) {
      for (const [key, claim] of group) {
        const record = current[key]
        if (!record || getProviderSessionClaimKey(record) !== claim) {
          group.delete(key)
        }
      }
    }
    if (!claims.size && !placedClaims.size) {
      pending.release()
    }
  }
  const unsubscribe = subscribeAppStoreKeys(['sleepingAgentSessionsByPaneKey'], pruneClaims)
  const pending = {
    onSessionLaunched,
    skipClaimKeys,
    claims,
    placedClaims,
    readers: new Set<Activation>(),
    release: () => {
      unsubscribe()
      if (pendingWakes.get(owner) === pending) {
        pendingWakes.delete(owner)
      }
    }
  } satisfies PendingWake
  pendingWakes.set(owner, pending)
  // Waking an in-place pane can synchronously retire its sleeping record.
  pruneClaims()
  return pending
}

export function queueWorktreeActivation(
  worktreeId: string,
  run: (
    isCurrent: () => boolean,
    getWake: (liveClaims?: ReadonlySet<string>) => Wake | undefined
  ) => Promise<WorktreeAgentActivationOutcome>,
  mobileWake?: MobileWake
): Promise<WorktreeAgentActivationOutcome> {
  const inventoryConnection = () =>
    resolveActivationPtyListScope(useAppStore.getState(), worktreeId)?.connectionId
  const connectionId = inventoryConnection()
  if (connectionId === undefined) {
    inFlight.delete(worktreeId)
    return Promise.resolve('blocked')
  }

  const owner = JSON.stringify([worktreeId, connectionId])
  const existing = inFlight.get(worktreeId)
  const wake = mobileWake ? rememberWake(owner, mobileWake) : pendingWakes.get(owner)
  if (existing?.connectionId === connectionId) {
    existing.desktopRequested ||= !mobileWake
    if (mobileWake) {
      existing.hasFreshClaims = true
    }
    existing.wake = wake ?? existing.wake
    existing.wake?.readers.add(existing)
    return existing.gate
  }

  const isCurrent = (): boolean =>
    inFlight.get(worktreeId) === request && inventoryConnection() === connectionId
  const getWake = (liveClaims?: ReadonlySet<string>): Wake | undefined => {
    const mobile = request.wake
    if (!mobile) {
      return undefined
    }
    // A pending mount survives a blocked gate. An in-place spawn may have
    // failed or the pane may have closed, so consult its owner again on return.
    const skipClaimKeys = new Set<string>()
    if (mobile.skipClaimKeys?.size && !request.hasFreshClaims) {
      const records = useAppStore.getState().sleepingAgentSessionsByPaneKey
      for (const [paneKey, record] of sleepingAgentRecordIndex.entries(records, worktreeId)) {
        const claim = getProviderSessionClaimKey(record)
        if (
          mobile.skipClaimKeys.has(claim) &&
          mobile.claims.get(paneKey) === claim &&
          !liveClaims?.has(claim)
        ) {
          dispatchHibernatedAgentWake({
            worktreeId,
            paneKey,
            wokenClaimKeys: skipClaimKeys,
            skipDeferredRetry: true
          })
        }
      }
    }
    // The sweep may retire the original pane before resuming a newer record
    // for the same conversation. Freeze the surviving claims for this sweep.
    const requested = new Set(mobile.claims.values())
    for (const claim of mobile.placedClaims.values()) {
      requested.add(claim)
    }
    return {
      onSessionLaunched: mobile.onSessionLaunched,
      matchesWake: (record) => requested.has(getProviderSessionClaimKey(record)),
      suppressNavigation: !request.desktopRequested,
      skipClaimKeys: request.hasFreshClaims ? mobile.skipClaimKeys : skipClaimKeys
    }
  }
  const attempt = (): Promise<WorktreeAgentActivationOutcome> =>
    isCurrent() ? run(isCurrent, getWake) : Promise.resolve('blocked')
  const gate = Promise.resolve()
    .then(attempt)
    .then((outcome) => {
      // Only retry a displaced read, once. A newer read on this host already owns recovery.
      if (
        outcome === 'blocked' &&
        request.wake &&
        inFlight.get(worktreeId)?.connectionId !== connectionId &&
        inventoryConnection() === connectionId &&
        pendingWakes.get(owner) === request.wake
      ) {
        // Recheck in-place owners, but this is still the same phone open.
        request.hasFreshClaims = false
        inFlight.set(worktreeId, request)
        return attempt()
      }
      return outcome
    })
    .then((outcome) => {
      const pending = pendingWakes.get(owner)
      if (outcome !== 'blocked' && pending && pending === request.wake) {
        pending.release()
      }
      return outcome
    })
    .catch((error: unknown) => {
      console.warn('[worktree-activation] recovery failed', error)
      return 'blocked' as const
    })
    .finally(() => {
      // A returning desktop may already be reading inventory for this wake.
      // Drop placed sessions only after the last overlapping read settles.
      request.wake?.readers.delete(request)
      if (request.wake && request.wake.readers.size === 0) {
        request.wake.placedClaims.clear()
        if (!request.wake.claims.size && pendingWakes.get(owner) === request.wake) {
          request.wake.release()
        }
      }
      if (inFlight.get(worktreeId) === request) {
        inFlight.delete(worktreeId)
      }
    })
  const request: Activation = {
    connectionId,
    gate,
    desktopRequested: !mobileWake,
    hasFreshClaims: Boolean(mobileWake),
    wake
  }
  wake?.readers.add(request)
  inFlight.set(worktreeId, request)
  return gate
}
