import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import { releaseWindowClaimItems } from '../../../shared/window-ownership/window-claim-batch-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type { ClaimResult } from '../../../shared/window-ownership/window-ownership-contracts'
import type { CommitMutationFn } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-reconcile-commit'
import {
  presentArrival,
  releasedArrivals,
  selectArrival,
  showsArrival,
  type MoveRequest,
  type WindowArrival
} from './window-arrival-front'
import { initialViewForClaim } from './window-ownership-validation'
import type { WindowGroupOwnership } from './window-group-service'
import {
  reopenMainWindowIfNeeded,
  validateTargetedRelease,
  workspacesOfClaims
} from './window-ownership-close-release'

export type ReleaseOptions = MoveRequest & {
  /** Expected landing window after release; refuses before mutation if any item lands elsewhere or receiver is closing. */
  readonly targetWindowKey?: string
  /** Expected direct-claim source window; refuses if any item moved elsewhere before commit. */
  readonly sourceWindowKey?: string
}

const noOpReleaseResult = (targetWindowKey: string | undefined): ClaimResult =>
  targetWindowKey !== undefined
    ? { ok: false, code: 'target_failed' }
    : { ok: true, windowKey: MAIN_WINDOW_KEY }

function validateReleaseSourceOwnership(
  state: WindowOwnershipState,
  items: readonly WindowClaim[],
  expectedSourceWindowKey: string
): 'invalid_target' | null {
  for (const entry of items) {
    if (state.claimByItem.get(claimItemIdentity(entry)) !== expectedSourceWindowKey) {
      return 'invalid_target'
    }
  }
  return null
}

async function commitValidatedRelease(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly mutate: CommitMutationFn
  readonly items: readonly WindowClaim[]
  readonly expectedSourceWindowKey?: string
  readonly options?: ReleaseOptions
  readonly releasedByWindow: ReadonlyMap<string, readonly WindowClaim[]>
  readonly targetReadyTimeoutMs: number
  readonly quiesceTimeoutMs: number
  readonly logLabel: string
}): Promise<ClaimResult> {
  const { state, ports, mutate, items, expectedSourceWindowKey, releasedByWindow } = params
  const options = params.options ?? {}
  const targetWindowKey = options.targetWindowKey
  const isShown = showsArrival(options)
  const mainReady = await reopenMainWindowIfNeeded({
    state,
    ports,
    releasedByWindow,
    targetReadyTimeoutMs: params.targetReadyTimeoutMs,
    logLabel: params.logLabel,
    cause: options.cause
  })
  if (!mainReady) {
    for (const [sourceWindowKey, released] of releasedByWindow) {
      if (ports.windows.isLive(sourceWindowKey)) {
        ports.windows.sendMoveFailed(sourceWindowKey, {
          workspaces: workspacesOfClaims(released),
          targetWindowKey: MAIN_WINDOW_KEY,
          reason: 'target_not_ready'
        })
      }
    }
    return { ok: false, code: 'commit_failed' }
  }
  const primaryItem = items[0]
  // Read now: a window picks another workspace once its own leaves.
  const { diff } = state.planMutation(ports, mutate(state.currentWindowClaims()).windows)
  const released = items.length > 0 ? items : [...releasedByWindow.values()].flat()
  const arrivals: readonly WindowArrival[] = !isShown
    ? []
    : releasedArrivals(state, ports, diff, released, targetWindowKey)
  const inFront = arrivals.find(({ front }) => front) ?? arrivals[0]
  const result = await executeClaimMutationReconcile({
    state,
    ports,
    mutate,
    ...(targetWindowKey !== undefined
      ? {
          requiredLiveTargetWindowKey: targetWindowKey,
          validateCommit: (_mutation, plan) =>
            validateTargetedRelease({
              state,
              ports,
              items,
              expectedSourceWindowKey,
              targetWindowKey,
              plan
            }),
          ...(targetWindowKey !== MAIN_WINDOW_KEY &&
          isShown &&
          primaryItem &&
          primaryItem.kind !== 'group'
            ? {
                resolveTargetView: (diff) => ({
                  windowKey: targetWindowKey,
                  view: initialViewForClaim(primaryItem, diff, targetWindowKey, inFront?.front)
                })
              }
            : {})
        }
      : options.sourceWindowKey !== undefined && items.length > 0
        ? {
            validateCommit: () =>
              validateReleaseSourceOwnership(state, items, options.sourceWindowKey!)
          }
        : {}),
    reason: 'release',
    quiesceTimeoutMs: params.quiesceTimeoutMs
  })
  if (!result.ok) {
    return result
  }
  for (const { windowKey, claims, front } of arrivals) {
    selectArrival(ports, windowKey, claims, front)
  }
  const presented = targetWindowKey ?? inFront?.windowKey
  if (presented !== undefined) {
    presentArrival(state, ports, presented, options)
  }
  return { ok: true, windowKey: targetWindowKey ?? MAIN_WINDOW_KEY }
}

export async function runReleaseWindowClaims(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly item?: WindowClaim
  readonly options?: ReleaseOptions
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
  readonly groups?: WindowGroupOwnership
}): Promise<ClaimResult> {
  const { state, ports, windowKey, item, options, quiesceTimeoutMs, targetReadyTimeoutMs } = params
  const targetWindowKey = options?.targetWindowKey
  if (windowKey === MAIN_WINDOW_KEY) {
    return noOpReleaseResult(targetWindowKey)
  }
  const expectedSourceWindowKey = options?.sourceWindowKey ?? windowKey
  if (params.groups?.isTabWindow(windowKey)) {
    if (targetWindowKey !== undefined) {
      return { ok: false, code: 'target_failed' }
    }
    const tabClaims = state.claimsByWindow.get(windowKey) ?? []
    const mainReady = await reopenMainWindowIfNeeded({
      state,
      ports,
      releasedByWindow: new Map([[windowKey, tabClaims]]),
      targetReadyTimeoutMs,
      logLabel: 'tab release',
      cause: options?.cause
    })
    if (!mainReady) {
      if (ports.windows.isLive(windowKey)) {
        ports.windows.sendMoveFailed(windowKey, {
          workspaces: workspacesOfClaims(tabClaims),
          targetWindowKey: MAIN_WINDOW_KEY,
          reason: 'target_not_ready'
        })
      }
      return { ok: false, code: 'commit_failed' }
    }
    const released = await params.groups.releaseNow(
      windowKey,
      item,
      'release',
      false,
      undefined,
      options
    )
    return released
      ? { ok: true, windowKey: MAIN_WINDOW_KEY }
      : { ok: false, code: 'commit_failed' }
  }
  if (targetWindowKey !== undefined && !item) {
    return { ok: false, code: 'item_not_found' }
  }
  const claims = state.claimsByWindow.get(windowKey)
  if (!claims || claims.length === 0) {
    return noOpReleaseResult(targetWindowKey)
  }
  const preview = releaseWindowClaims(state.currentWindowClaims(), windowKey, item)
  if (preview.affectedWindowKeys.length === 0) {
    return noOpReleaseResult(targetWindowKey)
  }
  if (targetWindowKey !== undefined && item) {
    const refusal = validateTargetedRelease({
      state,
      ports,
      items: [item],
      expectedSourceWindowKey,
      targetWindowKey,
      plan: state.planMutation(ports, preview.windows)
    })
    if (refusal) {
      return { ok: false, code: refusal }
    }
  }
  const closesWindow = preview.windowsToClose.includes(windowKey)
  const targetItemId = item ? claimItemIdentity(item) : null
  const releasedClaims =
    targetItemId === null || closesWindow
      ? claims
      : claims.filter((claim) => claimItemIdentity(claim) === targetItemId)
  return commitValidatedRelease({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey, item),
    items: item ? [item] : [],
    expectedSourceWindowKey,
    options,
    releasedByWindow: new Map([[windowKey, releasedClaims]]),
    targetReadyTimeoutMs,
    quiesceTimeoutMs,
    logLabel: 'release'
  })
}

/** Atomically release matching claims across any secondary windows, reopening main if a closing window returns to it. */
export async function runReleaseWindowClaimItems(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly items: readonly WindowClaim[]
  readonly options?: ReleaseOptions
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
}): Promise<ClaimResult> {
  const { state, ports, items, options, quiesceTimeoutMs, targetReadyTimeoutMs } = params
  const targetWindowKey = options?.targetWindowKey
  if (items.length === 0) {
    return targetWindowKey !== undefined
      ? { ok: false, code: 'item_not_found' }
      : { ok: true, windowKey: MAIN_WINDOW_KEY }
  }
  const preview = releaseWindowClaimItems(state.currentWindowClaims(), items)
  if (preview.affectedWindowKeys.length === 0) {
    return noOpReleaseResult(targetWindowKey)
  }
  if (targetWindowKey !== undefined) {
    const refusal = validateTargetedRelease({
      state,
      ports,
      items,
      expectedSourceWindowKey: options?.sourceWindowKey,
      targetWindowKey,
      plan: state.planMutation(ports, preview.windows)
    })
    if (refusal) {
      return { ok: false, code: refusal }
    }
  } else if (options?.sourceWindowKey !== undefined) {
    const refusal = validateReleaseSourceOwnership(state, items, options.sourceWindowKey)
    if (refusal) {
      return { ok: false, code: refusal }
    }
  }
  const itemIds = new Set(items.map((claim) => claimItemIdentity(claim)))
  const closingSet = new Set(preview.windowsToClose)
  const releasedByWindow = new Map<string, readonly WindowClaim[]>()
  for (const windowKey of preview.affectedWindowKeys) {
    const claims = state.claimsByWindow.get(windowKey)
    if (!claims || claims.length === 0) {
      continue
    }
    const released = closingSet.has(windowKey)
      ? claims
      : claims.filter((claim) => itemIds.has(claimItemIdentity(claim)))
    if (released.length > 0) {
      releasedByWindow.set(windowKey, released)
    }
  }
  return commitValidatedRelease({
    state,
    ports,
    mutate: (current) => releaseWindowClaimItems(current, items),
    items,
    expectedSourceWindowKey: options?.sourceWindowKey,
    options,
    releasedByWindow,
    targetReadyTimeoutMs,
    quiesceTimeoutMs,
    logLabel: 'batch release'
  })
}
