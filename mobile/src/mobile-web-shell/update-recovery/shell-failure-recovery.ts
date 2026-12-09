import type {
  MobileWebShellFailureCause,
  MobileWebShellManifestFacts,
  MobileWebShellOpenFailureDetailKind,
  MobileWebShellReportedFailure,
  MobileWebShellGates,
  MobileWebShellSession,
  MobileWebShellSessionEffect,
  MobileWebShellSessionState,
  MobileWebShellStep
} from '../session/mobile-web-shell-session-contract'
import { step } from '../session/mobile-web-shell-session-step'
import { CHECKING } from '../host-gates/mobile-web-shell-gates'

const REMOUNT = { kind: 'remount' } as const

export const CLEAR_RETRY_FLAGS = {
  manifestFirst: false,
  redownloadBuildId: null,
  retryingSameBuildId: null,
  sameBuildReopened: false
} as const

// Resolve a servable manifest against the cached build and any one-shot retry intent.
export function resolveManifestOpen(
  session: MobileWebShellSession,
  manifest: MobileWebShellManifestFacts,
  view: Pick<
    MobileWebShellSession,
    'ownsHostArea' | 'pageRoutes' | 'pageRouteGrants' | 'routeGrants' | 'routes'
  >,
  openCachedGeneration: (
    session: MobileWebShellSession,
    cached: NonNullable<MobileWebShellSession['cached']>,
    patch: Partial<MobileWebShellSession>
  ) => MobileWebShellStep
): MobileWebShellStep {
  const sameBuild = session.cached?.buildId === manifest.buildId
  const deleteCache = sameBuild && session.redownloadBuildId === manifest.buildId
  if (sameBuild && !deleteCache && session.cached !== null) {
    return openCachedGeneration(session, session.cached, {
      ...view,
      ...CLEAR_RETRY_FLAGS,
      verdicted: true,
      sameBuildReopened: session.retryingSameBuildId === manifest.buildId
    })
  }
  return step(
    session,
    {
      ...view,
      ...CLEAR_RETRY_FLAGS,
      ...(deleteCache ? { cached: null, repairedGenerationBuildId: manifest.buildId } : {}),
      verdicted: true,
      requestedBuildId: manifest.buildId,
      requestedCompat: manifest,
      state: {
        kind: 'fetching',
        completedAssets: 0,
        totalAssets: manifest.totalAssets,
        receivedBytes: 0,
        totalBytes: manifest.totalBytes
      }
    },
    deleteCache ? [{ kind: 'delete-cache' }, { kind: 'download' }] : [{ kind: 'download' }]
  )
}

// The session reducer owns flow restarts; recovery only decides when deleting the host cache is warranted.
export type RefetchAfterDelete = (
  session: MobileWebShellSession,
  gates: MobileWebShellGates,
  buildId: string
) => MobileWebShellStep

export type ShellFailureContext = {
  readonly reclaimed?: boolean
  readonly detail?: string
  readonly detailKind?: MobileWebShellOpenFailureDetailKind
}

function isOpenFailureReason(reason: MobileWebShellFailureCause): boolean {
  return (
    reason === 'document-load-failed' ||
    reason === 'page-fault' ||
    reason === 'generation-unreadable'
  )
}

// Each failure keeps its own single retry so one cannot use up another's. Only an unreadable generation not yet repaired this session deletes files unasked (even freshly verified bytes can be evicted later):
// a failed document proves nothing about its bytes, so a page bug must not cost a redownload on every entry.
// Ignore reports outside ready: retired-view batches must not interrupt recovery already in flight.
export function reduceShellFailed(
  session: MobileWebShellSession,
  reason: MobileWebShellReportedFailure,
  refetch: RefetchAfterDelete,
  context: ShellFailureContext = {}
): MobileWebShellStep {
  const { reclaimed = false, detail, detailKind } = context
  if (reason === 'host-profile-unreadable') {
    // Terminal failures advance flow so pending startup work is cancelled and its completions rejected.
    return step(session, { state: failedState(session, reason), flow: session.flow + 1 })
  }
  if (session.state.kind !== 'ready') {
    return step(session, {})
  }
  const buildId = session.state.buildId
  switch (reason) {
    case 'isolation-unavailable':
      return step(session, { state: failedState(session, reason), flow: session.flow + 1 })
    case 'render-process-gone': {
      const remount = reclaimed ? ({ kind: 'remount', inForeground: true } as const) : REMOUNT
      const preserveCache =
        session.livenessRecoveryBuildId === buildId || session.everPaintedBuildId === buildId
      if (!session.autoRemountedOnce && !session.sameBuildReopened) {
        return step(session, { autoRemountedOnce: true }, [remount])
      }
      return step(session, {
        sameBuildReopened: false,
        state: failedState(session, reason, {
          ...(preserveCache ? { buildId } : {}),
          sameBuildFailed: session.sameBuildReopened,
          preserveCacheOnRetry: preserveCache
        })
      })
    }
    case 'document-load-failed':
    case 'page-fault': {
      const postPaintFaultLoop =
        reason === 'page-fault' &&
        session.pagePainted &&
        session.postPaintFaultRemountBuildId === buildId
      // Shared 1-auto-remount allowance per recovery round; skip when an explicit Retry already reopened the same confirmed build or a painted page faulted twice in one round.
      if (!session.autoRemountedOnce && !session.sameBuildReopened && !postPaintFaultLoop) {
        return step(
          session,
          {
            autoRemountedOnce: true,
            ...(reason === 'page-fault' && session.pagePainted
              ? { postPaintFaultRemountBuildId: buildId }
              : {})
          },
          [REMOUNT]
        )
      }
      // Only a painted page proves its bytes render, and only once for page-fault; foreground watchdog and post-paint open failures always preserve verified cache.
      const firstPaintedFault =
        reason === 'page-fault' && session.pagePainted && session.pageFaultBuildId !== buildId
      const preserveCacheOnRetry =
        reason === 'page-fault'
          ? firstPaintedFault || session.livenessRecoveryBuildId === buildId
          : session.livenessRecoveryBuildId === buildId || session.everPaintedBuildId === buildId
      return step(session, {
        ...(firstPaintedFault ? { pageFaultBuildId: buildId } : {}),
        sameBuildReopened: false,
        state: failedState(session, reason, {
          buildId,
          detail,
          detailKind,
          sameBuildFailed: session.sameBuildReopened,
          preserveCacheOnRetry
        })
      })
    }
    case 'generation-unreadable': {
      const alreadyRepaired = buildId === session.repairedGenerationBuildId
      return session.retriedOnce || alreadyRepaired || session.gates === null
        ? step(session, {
            sameBuildReopened: false,
            state: failedState(session, reason, {
              buildId,
              detail,
              sameBuildFailed: session.sameBuildReopened
            })
          })
        : refetch(session, session.gates, buildId)
    }
  }
}

type StartFlow = (
  session: MobileWebShellSession,
  gates: MobileWebShellGates,
  patch: Partial<MobileWebShellSession>,
  before: readonly MobileWebShellSessionEffect[]
) => MobileWebShellStep

export function reduceRetryPressed(
  session: MobileWebShellSession,
  startFlow: StartFlow
): MobileWebShellStep {
  const failed = session.state.kind === 'failed' ? session.state : null
  const openFailure = failed !== null && isOpenFailureReason(failed.reason)
  const failedBuildId = openFailure ? (failed.buildId ?? null) : null
  const unreadable = failed?.reason === 'generation-unreadable'
  const alreadyVerified =
    failedBuildId !== null && failedBuildId === session.verifiedDownloadBuildId
  const alreadyRepaired =
    failedBuildId !== null && failedBuildId === session.repairedGenerationBuildId
  // Allow at most one fresh redownload for a previously-cached build (or one cache repair for an unreadable build), only after checking the host manifest first.
  const redownloadIfSameBuild =
    openFailure &&
    failedBuildId !== null &&
    (unreadable ? !alreadyRepaired : !alreadyVerified) &&
    failed.preserveCacheOnRetry !== true
  // Only explicit retry (or healthy page-painted) resets the shared auto-remount allowance; reconnect must not grant another remount.
  const reset = {
    retriedOnce: false,
    autoRemountedOnce: false,
    postPaintFaultRemountBuildId: null,
    livenessRecoveryBuildId: null,
    manifestFirst: openFailure,
    redownloadBuildId: redownloadIfSameBuild ? failedBuildId : null,
    retryingSameBuildId: openFailure && !redownloadIfSameBuild ? failedBuildId : null,
    sameBuildReopened: false
  }
  return session.gates === null
    ? step(session, {
        ...reset,
        updateNotice: null,
        requestedBuildId: null,
        requestedCompat: null,
        state: CHECKING,
        flow: session.flow + 1
      })
    : startFlow(session, session.gates, { ...reset, cached: null }, [])
}

function failedState(
  session: MobileWebShellSession,
  reason: MobileWebShellReportedFailure,
  extra: {
    readonly buildId?: string
    readonly detailKind?: MobileWebShellOpenFailureDetailKind
    readonly detail?: string
    readonly sameBuildFailed?: boolean
    readonly preserveCacheOnRetry?: boolean
  } = {}
): MobileWebShellSessionState {
  return {
    kind: 'failed',
    reason,
    retriedOnce: session.retriedOnce,
    ...(extra.buildId !== undefined ? { buildId: extra.buildId } : {}),
    ...(extra.detailKind !== undefined ? { detailKind: extra.detailKind } : {}),
    ...(extra.detail !== undefined && extra.detail !== '' ? { detail: extra.detail } : {}),
    ...(extra.sameBuildFailed === true ? { sameBuildFailed: true } : {}),
    ...(extra.preserveCacheOnRetry === true ? { preserveCacheOnRetry: true } : {})
  }
}
