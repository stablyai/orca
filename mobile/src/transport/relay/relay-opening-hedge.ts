import type { ScheduleTimer } from '../../platform/timer-scheduler'
import type { MobileRelayRpcSession } from './mobile-relay-rpc-session-contract'
import { isExplicitCredentialRejection } from './relay-credential-eligibility'
import {
  ReplacementAuthenticationTimeoutError,
  waitForAuthenticated
} from './replacement-session-authentication'

function choosePreferredFailure(primaryError: Error | null, backupError: Error | null): Error {
  if (backupError && isExplicitCredentialRejection(backupError)) {
    return backupError
  }
  if (primaryError && isExplicitCredentialRejection(primaryError)) {
    return primaryError
  }
  if (
    backupError &&
    (!(backupError instanceof ReplacementAuthenticationTimeoutError) || !primaryError) &&
    (!primaryError || primaryError instanceof ReplacementAuthenticationTimeoutError)
  ) {
    return backupError
  }
  return primaryError ?? backupError ?? new Error('relay dial failed')
}

// On cellular, a blackholed initial socket otherwise waits out the full 12 s opening deadline twice (#78722).
export const RELAY_OPENING_HEDGE_MS = 2_500

/**
 * Waits for a relay session to authenticate, launching one staggered backup socket if the primary
 * remains stuck in the `opening` stage past RELAY_OPENING_HEDGE_MS. Closes the losing socket.
 */
export function waitForRelaySessionWithOpeningHedge(args: {
  primary: MobileRelayRpcSession
  openBackup: () => MobileRelayRpcSession
  timeoutMs: number
  aborted: () => boolean
  subscribeAbort?: (check: () => void) => () => void
  setTimer?: ScheduleTimer
  clearTimer?: typeof clearTimeout
}): Promise<MobileRelayRpcSession> {
  const { primary, openBackup, timeoutMs, aborted, subscribeAbort } = args
  const setTimer = args.setTimer ?? setTimeout
  const clearTimer = args.clearTimer ?? clearTimeout

  if (primary.getState() === 'connected') {
    return Promise.resolve(primary)
  }

  return new Promise<MobileRelayRpcSession>((resolve, reject) => {
    let settled = false
    let primaryFailed = false
    let primaryError: Error | null = null
    let backup: MobileRelayRpcSession | null = null
    let backupFailed = false
    let backupError: Error | null = null
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null
    let unsubStage: (() => void) | null = null

    const clearHedge = (): void => {
      if (hedgeTimer !== null) {
        clearTimer(hedgeTimer)
        hedgeTimer = null
      }
      unsubStage?.()
      unsubStage = null
    }

    const win = (winner: MobileRelayRpcSession, loser: MobileRelayRpcSession | null): void => {
      if (settled) {
        winner.close()
        return
      }
      settled = true
      clearHedge()
      loser?.close()
      resolve(winner)
    }

    const fail = (error: Error): void => {
      if (settled) {
        return
      }
      settled = true
      clearHedge()
      primary.close()
      backup?.close()
      reject(error)
    }

    const onStage = primary.onDialStageChange?.((stage) => {
      if (stage !== 'opening') {
        clearHedge()
      }
    })
    unsubStage = onStage ?? null

    if (primary.getState() === 'connecting' && primary.getDialStage?.() === 'opening') {
      hedgeTimer = setTimer(() => {
        hedgeTimer = null
        unsubStage?.()
        unsubStage = null
        if (
          settled ||
          aborted() ||
          primary.getState() !== 'connecting' ||
          primary.getDialStage?.() !== 'opening'
        ) {
          return
        }
        let candidate: MobileRelayRpcSession
        try {
          candidate = openBackup()
        } catch {
          return
        }
        backup = candidate
        void waitForAuthenticated(candidate, timeoutMs, aborted, subscribeAbort).then(
          () => win(candidate, primary),
          (error: unknown) => {
            backupFailed = true
            const raw = error instanceof Error ? error : new Error(String(error))
            const failure = candidate.getFailure() ?? raw
            backupError = failure
            candidate.close()
            if (aborted() || primaryFailed || isExplicitCredentialRejection(failure)) {
              fail(choosePreferredFailure(primaryError, backupError))
            }
          }
        )
      }, RELAY_OPENING_HEDGE_MS)
    }

    void waitForAuthenticated(primary, timeoutMs, aborted, subscribeAbort).then(
      () => win(primary, backup),
      (error: unknown) => {
        clearHedge()
        primaryFailed = true
        const raw = error instanceof Error ? error : new Error(String(error))
        primaryError = primary.getFailure() ?? raw
        primary.close()
        if (aborted() || !backup || backupFailed) {
          fail(choosePreferredFailure(primaryError, backupError))
        }
      }
    )
  })
}
