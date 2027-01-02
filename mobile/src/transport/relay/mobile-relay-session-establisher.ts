import type { MobileEndpointSupervisorDependencies } from '../connection/mobile-endpoint-supervisor-contract'
import {
  dialRelayThroughDirectorFallback,
  RelayDialAbortedError
} from '#shared/remote-runtime/relay/client/relay-director-fallback'
import { isPhoneDirectorResolutionFailure } from './mobile-relay-director-fallback'
import { RelayHostOfflineStreak } from '#shared/remote-runtime/relay/client/relay-host-offline-streak'
import {
  RelayDirectorHttpError,
  RelayResolveTimeoutBudget
} from '#shared/remote-runtime/relay/client/relay-director-resolve'
import { persistResumeConfirmation } from './mobile-relay-credential-rotation'
import { isExplicitCredentialRejection } from './relay-credential-eligibility'
import { relayHostReachabilityForFailure } from './relay-host-reachability-latch'
import { isDirectorRefusal } from './relay-director-refusal-streak'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { RelayReconnectController } from './mobile-relay-reconnect-controller'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { MobileRelayEndpoint } from '#shared/remote-runtime/relay/mobile-relay-credential-contract'
import { RELAY_HOST_CLOSE_REASON } from '#shared/remote-runtime/relay/relay-host-close-reason'
import { waitForAuthenticated } from './replacement-session-authentication'
import { waitForRelaySessionWithOpeningHedge } from './relay-opening-hedge'
import { waitForResumeConfirmationWithAbort } from './mobile-relay-resume-confirmation'
import type { ScheduleTimer } from '../../platform/timer-scheduler'
import { encodeBase64Url } from '#shared/text/base64-url'
import { toError } from '#shared/errors/to-error'

type EstablishResult = { ok: true } | { ok: false; error: Error }

function directWon(logical: StableLogicalRpcClient): boolean {
  return logical.getActivePath() !== 'relay' && logical.getState() === 'connected'
}

// Own candidate relays through cell resolution, logical migration and best-effort resume bookkeeping.
export class MobileRelaySessionEstablisher {
  private relay: MobileRelayEndpoint
  private readonly hostOfflineStreak: RelayHostOfflineStreak
  private readonly resolveTimeout = new RelayResolveTimeoutBudget()
  private resolutionCause?: Error
  // A director 401 for an older token: the next attempt gives pending the director lookup, so a moved host's
  // pending can find its cell, while current stays eligible (it is retired only by pending's promotion).
  private pendingLookupNext = false

  constructor(
    private readonly args: {
      logical: StableLogicalRpcClient
      controller: RelayReconnectController
      openRelay: MobileEndpointSupervisorDependencies['openRelay']
      randomBytes: (length: number) => Uint8Array
      writeBundle: (bundle: MobileRelayCredentialBundle) => Promise<void>
      isActive: () => boolean
      isForeground: () => boolean
      isStopped: () => boolean
      hostId: string
      relay: MobileRelayEndpoint
      resolveRelay: MobileEndpointSupervisorDependencies['resolveRelay']
      setRelayRouting: MobileEndpointSupervisorDependencies['setRelayRouting']
      bundle: () => MobileRelayCredentialBundle | null
      adoptBundle: (bundle: MobileRelayCredentialBundle) => void
      // fromLiveDirect: Relay replaced a direct session that had connected, i.e. the direct path just failed.
      recordMigration: (fromLiveDirect: boolean) => void
      // Owns the stopped/disconnected guard so late bookkeeping cannot arm a stale timer.
      scheduleLease: (expiry: number | null) => void
      scheduleDirectProbe: () => void
      onBookkeepingError: (error: Error) => void
      onDialFailure: (error: Error) => void
      subscribeAbort?: (check: () => void) => () => void
      setTimer?: ScheduleTimer
      clearTimer?: typeof clearTimeout
    }
  ) {
    this.relay = args.relay
    this.hostOfflineStreak = new RelayHostOfflineStreak(() => args.logical.getLastConnectedAt())
  }

  async adoptRelay(relay: MobileRelayEndpoint): Promise<void> {
    // A stopped supervisor’s successor owns routing after removal/re-pairing.
    if (this.args.isStopped()) {
      return
    }
    await this.args.setRelayRouting(this.args.hostId, relay)
    this.relay = relay
  }

  // endsWithSession: a spare that must not outlive the live session, so it skips the slow director lookup.
  // Try the next credential only after the relay refuses one; pending comes last (relayDialCandidates).
  async dialEligible(
    credentials: { token: string; version: number }[],
    shouldAbort?: () => boolean,
    endsWithSession = false
  ): Promise<
    | { outcome: 'established' }
    | { outcome: 'aborted' }
    | {
        outcome: 'failed'
        error: Error | null
        evidence?: Error
        directorRefusal?: Error
        earlierFailure?: Error
      }
  > {
    let lastError: Error | null = null
    let refusal: Error | undefined
    let directorRefusal: Error | undefined
    const pendingToken = this.args.bundle()?.pending?.token
    const pendingFirst = this.pendingLookupNext
    this.pendingLookupNext = false
    const ordered = pendingFirst
      ? [
          ...credentials.filter((credential) => credential.token === pendingToken),
          ...credentials.filter((credential) => credential.token !== pendingToken)
        ]
      : credentials
    this.resolutionCause = undefined
    for (const credential of ordered) {
      // After a director 401 the rest only redial the cell that sent us there, which can know only the newer
      // pending install; redialing current or grace would just repeat its wrong-assignment answer.
      if (directorRefusal && credential.token !== pendingToken) {
        continue
      }
      // The director admits one resolve per host per window, so after any lookup the rest only dial the cell.
      const result = await this.dial(
        credential,
        !this.resolutionCause && !endsWithSession,
        credential.token !== pendingToken,
        shouldAbort,
        endsWithSession
      )
      if (result.ok) {
        return { outcome: 'established' }
      }
      if (result.error instanceof RelayDialAbortedError) {
        return { outcome: 'aborted' }
      }
      lastError = result.error
      this.args.onDialFailure(result.error)
      if (isExplicitCredentialRejection(result.error)) {
        // Why: a rejected version stays invalid; retry only the later credentials. Pending is the exception: its
        // install may commit after this refusal, so it stays dialable on the slow credential reprobe, and only a
        // confirmed version is retired.
        if (credential.token !== pendingToken) {
          this.args.controller.recordRejectedCredential(credential.version)
        }
        refusal ??= result.error
        continue
      }
      // A director 401 can be stale (it reads a store an edge-hosted host may have outgrown), so it condemns
      // nothing: try pending at this cell now, and give pending the lookup on the next attempt.
      if (!isDirectorRefusal(result.error)) {
        break
      }
      this.pendingLookupNext ||= pendingToken !== undefined && credential.token !== pendingToken
      directorRefusal = result.error
    }
    const lastVerdict = relayHostReachabilityForFailure(lastError)
    // Not reaching the cell takes back no refusal from earlier in the attempt.
    const verdictless = lastVerdict === 'connecting' || lastVerdict === 'unreachable'
    return {
      outcome: 'failed',
      error: lastError,
      // Spare pacing keeps refusals even when the last dial supersedes the visible verdict.
      earlierFailure: refusal ?? directorRefusal ?? this.resolutionCause,
      // A verdict-less last failure (say, a director 503 for pending) must not reopen the refused verdict.
      evidence: verdictless ? refusal : undefined,
      // Pending's verdict-less cell answer after a director 401 still counts toward slowing retries.
      directorRefusal: verdictless ? directorRefusal : undefined
    }
  }

  // redialUnchanged: false for pending, which a same-cell answer gives no new reason to retry this attempt.
  dial(
    credential: { token: string; version: number },
    canResolve = true,
    redialUnchanged = true,
    shouldAbort?: () => boolean,
    endsWithSession = false
  ): Promise<EstablishResult> {
    return dialRelayThroughDirectorFallback({
      canResolve,
      redialUnchanged,
      resumeToken: credential.token,
      hostOfflineStreak: endsWithSession ? undefined : this.hostOfflineStreak,
      relay: () => this.relay,
      dial: () => this.establish(credential, shouldAbort, endsWithSession),
      resolveRelay: (input, cause) => {
        this.resolutionCause = cause
        return this.resolveRelay(input, cause)
      },
      // A director answer landing after a direct win is stale; direct rotation's route still goes through adoptRelay.
      persistResolvedRelay: (resolved) =>
        directWon(this.args.logical) ? Promise.resolve() : this.adoptRelay(resolved),
      isResolutionFailure: isPhoneDirectorResolutionFailure
    })
  }

  private async resolveRelay(
    input: {
      relay: MobileRelayEndpoint
      resumeToken: string
    },
    cause: Error
  ): Promise<MobileRelayEndpoint> {
    try {
      const resolved = await this.args.resolveRelay({
        ...input,
        timeoutMs: this.resolveTimeout.timeoutMs
      })
      this.resolveTimeout.succeeded()
      return resolved
    } catch (error) {
      this.resolveTimeout.failed(error)
      // A director that can't be reached either must not hide that the cell was unreachable.
      throw !(error instanceof RelayDirectorHttpError) &&
        relayHostReachabilityForFailure(cause) === 'unreachable'
        ? cause
        : error
    }
  }

  private async establish(
    credential: {
      token: string
      version: number
    },
    extraAbort?: () => boolean,
    endsWithSession = false
  ): Promise<EstablishResult> {
    const { args } = this
    const bundle = args.bundle()
    let session: ReturnType<typeof args.openRelay> | undefined
    // Once authenticated, a spare takes over from the ended session instead of ending with it.
    const endedWithSession = (): boolean =>
      endsWithSession &&
      args.logical.getState() !== 'connected' &&
      session?.getState() !== 'connected'
    const aborted = (): boolean =>
      !args.isActive() ||
      !args.bundle() ||
      directWon(args.logical) ||
      endedWithSession() ||
      Boolean(extraAbort?.())
    // Why: director resolution and grace fallback can finish after background/stop, direct win, or live retained socket proof.
    if (!bundle || aborted()) {
      return { ok: false, error: new RelayDialAbortedError() }
    }
    let fromLiveDirect = false
    const openCandidate = (): ReturnType<typeof args.openRelay> =>
      args.openRelay(
        this.relay,
        credential,
        `confirm-${encodeBase64Url(args.randomBytes(16))}`,
        // Read the controller latch because close reasons can arrive after the dial failed; only connection clears it.
        (reason) => {
          if (reason === RELAY_HOST_CLOSE_REASON.SIGNED_OUT) {
            args.controller.assertHostReachability('signed-out')
          }
        }
      )
    try {
      session = openCandidate()
    } catch (error) {
      // Why: a socket constructor throw is a failed dial; it must book a retry, not reject the recovery.
      return { ok: false, error: toError(error) }
    }
    try {
      const subscribeAbort = (check: () => void): (() => void) => {
        const unsubState = args.logical.onStateChange(() => check())
        const unsubInbound = args.logical.onInbound?.(check)
        const unsubExternal = args.subscribeAbort?.(check)
        return () => {
          unsubState()
          unsubInbound?.()
          unsubExternal?.()
        }
      }
      // Replacing a live connected session must wait for resume confirmation before cutover so a broker hiccup never retires a working relay.
      if (
        args.logical.getState() === 'connected' &&
        !session.getResumeConfirmation() &&
        session.whenResumeConfirmed
      ) {
        await waitForAuthenticated(session, 12_000, aborted, subscribeAbort)
        if (aborted()) {
          throw new Error('migration superseded')
        }
        const confirmWait = await waitForResumeConfirmationWithAbort(
          session.whenResumeConfirmed(),
          aborted,
          subscribeAbort,
          // If the incumbent drops mid-wait, stop holding the authenticated replacement back and cut over immediately.
          () => args.logical.getState() !== 'connected'
        )
        if (confirmWait.status === 'failed') {
          throw session.getFailure() ?? new Error('relay resume confirmation missing')
        }
      } else if (
        args.logical.getState() !== 'connected' &&
        !endsWithSession &&
        session.getState() === 'connecting' &&
        session.getDialStage?.() === 'opening'
      ) {
        session = await waitForRelaySessionWithOpeningHedge({
          primary: session,
          openBackup: openCandidate,
          timeoutMs: 12_000,
          aborted,
          subscribeAbort,
          setTimer: args.setTimer,
          clearTimer: args.clearTimer
        })
      }
      fromLiveDirect =
        args.logical.getActivePath() !== 'relay' && args.logical.getLastConnectedAt() !== null
      // Why: backgrounding, a direct winner, or a proven-live retained relay withdraws this dial before cutover.
      await args.logical.migrateTo(session, 'relay', undefined, aborted, args.subscribeAbort)
    } catch (error) {
      session.close()
      if (aborted()) {
        return { ok: false, error: new RelayDialAbortedError() }
      }
      const thrown = toError(error)
      // Preserve a backup socket's typed refusal instead of overwriting it with the stalled primary's failure.
      return {
        ok: false,
        error: isExplicitCredentialRejection(thrown) ? thrown : (session.getFailure() ?? thrown)
      }
    }
    args.controller.setActiveSession(session)
    if (!args.isForeground()) {
      args.controller.suspendActiveRelay(args.logical)
    }
    args.recordMigration(fromLiveDirect)
    const applyConfirmation = async (): Promise<void> => {
      const currentBundle = args.bundle() ?? bundle
      try {
        const applied = await persistResumeConfirmation({
          session,
          bundle: currentBundle,
          usedCredentialVersion: credential.version,
          writeBundle: args.writeBundle
        })
        if (args.isStopped()) {
          return
        }
        args.adoptBundle(applied.bundle)
        if (applied.bundle.current.version !== currentBundle.current.version) {
          // Pending was promoted; the old versions' refusals would force a needless direct rotation.
          args.controller.completeCredentialRefresh()
        }
        args.scheduleLease(applied.leaseExpiry)
      } catch (error) {
        // Report post-migration bookkeeping separately; counting it as dial failure could suspend the healthy session.
        args.onBookkeepingError(toError(error))
      }
    }
    if (session.getResumeConfirmation() || !session.whenResumeConfirmed) {
      await applyConfirmation()
    } else {
      // Schedule from relay-hello expiry immediately, then persist the renewed/promoted confirmation once pipelined confirm lands.
      const sessionGeneration = args.logical.getGeneration()
      args.scheduleLease(session.getResumeExpiresAt())
      void session.whenResumeConfirmed().then((confirmed) => {
        if (confirmed && !args.isStopped() && args.logical.getGeneration() === sessionGeneration) {
          void applyConfirmation()
        }
      })
    }
    args.scheduleDirectProbe()
    return { ok: true }
  }
}
