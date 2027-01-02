import type { RpcClient } from '../rpc/rpc-client-contract'
import {
  relayDialStageBudgetMs,
  relayDialStageSource,
  type RelayDialStage
} from './relay-dial-stage'

export class ReplacementAuthenticationTimeoutError extends Error {
  constructor(
    readonly stage: RelayDialStage | null,
    budgetMs: number
  ) {
    super(
      stage
        ? `replacement session authentication timed out (${stage}, ${Math.round(budgetMs / 1000)}s)`
        : 'replacement session authentication timed out'
    )
    this.name = 'ReplacementAuthenticationTimeoutError'
  }
}

/** The socket never opened, so the phone has no sign that the cell is there. */
export function isOpeningTimeout(error: Error | null): boolean {
  return error instanceof ReplacementAuthenticationTimeoutError && error.stage === 'opening'
}

// Cut over only after authenticated connected state; socket open alone is insufficient.
// Give progressing relay stages separate budgets so slow assignment does not restart the same work through director fallback.
export function waitForAuthenticated(
  session: RpcClient,
  timeoutMs: number,
  shouldAbort?: () => boolean,
  subscribeAbort?: (check: () => void) => () => void
): Promise<void> {
  if (shouldAbort?.()) {
    return Promise.reject(new Error('migration superseded'))
  }
  if (session.getState() === 'connected') {
    return Promise.resolve()
  }
  const stages = relayDialStageSource(session)
  return new Promise((resolve, reject) => {
    let settled = false
    let unsubscribe: (() => void) | null = null
    let unsubscribeStage: (() => void) | null = null
    let unsubscribeAbort: (() => void) | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const abortIfSuperseded = (): boolean => {
      if (!shouldAbort?.()) {
        return false
      }
      finish()
      reject(new Error('migration superseded'))
      return true
    }
    // Why: armed before subscribing — a synchronous notification during registration
    // must find a timer to clear, or a settled wait leaves it running for 12s.
    arm(stages?.getDialStage() ?? null)
    unsubscribe = session.onStateChange((state) => {
      if (abortIfSuperseded()) {
        return
      }
      if (state === 'connected') {
        finish()
        resolve()
      } else if (state === 'auth-failed' || state === 'disconnected') {
        finish()
        reject(new Error(`replacement session ${state}`))
      }
    })
    if (settled) {
      // Why: the notification fired inside onStateChange, before we held the handle.
      unsubscribe()
      unsubscribe = null
    } else if (stages) {
      unsubscribeStage = stages.onDialStageChange((stage) => {
        if (!abortIfSuperseded()) {
          arm(stage)
        }
      })
    }
    if (!settled && subscribeAbort) {
      unsubscribeAbort = subscribeAbort(() => {
        abortIfSuperseded()
      })
      if (settled) {
        unsubscribeAbort()
        unsubscribeAbort = null
      }
    }

    function arm(stage: RelayDialStage | null): void {
      if (settled) {
        return
      }
      if (timer) {
        clearTimeout(timer)
      }
      const budgetMs =
        stage === null || stage === 'opening' ? timeoutMs : relayDialStageBudgetMs(stage)
      timer = setTimeout(() => {
        finish()
        reject(new ReplacementAuthenticationTimeoutError(stage, budgetMs))
      }, budgetMs)
    }

    function finish(): void {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      unsubscribe?.()
      unsubscribe = null
      unsubscribeStage?.()
      unsubscribeStage = null
      unsubscribeAbort?.()
      unsubscribeAbort = null
    }
  })
}
