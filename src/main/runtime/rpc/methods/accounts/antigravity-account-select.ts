import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { AntigravityAccountSelectParams } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import type {
  AntigravityAccountSelectResult,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import { antigravityChatSignIn } from '../../../../antigravity/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../../../antigravity/antigravity-chat-sign-in'
import { AGY_HOST_SELECTION } from '../../../../antigravity/agy-account-selection'
import {
  withAntigravityChatBackend,
  type AgyLaunchSettingsRuntime
} from './antigravity-chat-backend'
import { forgetAgyLogin } from './agy-login-change'
import { answerAntigravityTerminalsAsk } from './antigravity-terminals-ask-answer'
import type { AntigravityAccountService } from '../../../../antigravity/native-account-service'
import type { AntigravitySelectionGuard } from '../../../../antigravity/native-account-selection-commit'

type SelectionRuntime = Pick<
  OrcaRuntimeService,
  'getUsageRateLimits' | 'onAntigravityAccountSwitched'
> &
  AgyLaunchSettingsRuntime

/** Selects a saved Antigravity account: agy's login now, chats at their next send, and the host's
 *  agy terminals per the running-sessions setting. */
export async function selectAntigravityAccount(
  params: z.infer<typeof AntigravityAccountSelectParams>,
  runtime: OrcaRuntimeService
): Promise<AntigravityAccountSelectResult> {
  const { target, accountId, answersAsk } = params
  const service = await getAntigravityAccountService(target)
  if (answersAsk) {
    return answerAntigravityTerminalsAsk(runtime, target, accountId, service)
  }
  // The sign-in writes agy's login itself; a switch now would race it.
  if (target.runtime === 'host' && antigravitySignInHoldsNativeLogin()) {
    throw new Error('Antigravity is signing in. Select an account after it finishes.')
  }
  const result = await applyAntigravityAccountSelection(runtime, service, params)
  if (!result) {
    throw new Error('Antigravity account selection did not complete.')
  }
  return { ...result, ...(await withAntigravityChatBackend(runtime, target, result)) }
}

export function selectAntigravityAccountAutomatically(
  runtime: SelectionRuntime,
  service: AntigravityAccountService,
  accountId: string,
  guard: AntigravitySelectionGuard
): Promise<AntigravityAccountSelectResult | undefined> {
  return applyAntigravityAccountSelection(
    runtime,
    service,
    {
      target: { runtime: 'host', wslDistro: null },
      accountId
    },
    guard
  )
}

async function applyAntigravityAccountSelection(
  runtime: SelectionRuntime,
  service: AntigravityAccountService,
  {
    target,
    accountId,
    movesRunningSessions,
    runningSessions
  }: {
    target: AntigravityAccountTarget
    accountId: string
    movesRunningSessions?: true
    runningSessions?: z.infer<typeof AntigravityAccountSelectParams>['runningSessions']
  },
  guard?: AntigravitySelectionGuard
): Promise<AntigravityAccountSelectResult | undefined> {
  // Undefined until agy's login is written; then the selection it replaced, which agy already
  // running in a terminal still holds (read in the same serialized step).
  const switched: { previous?: string | null } = {}
  // New chats use the account at once; running ones move at their next send (the selection
  // noted by the host's vault drives that).
  const wrote = (previous: string | null) => {
    switched.previous = previous
  }
  const pending = guard
    ? service.selectAccountIfIdle(accountId, guard, wrote)
    : service.selectAccount(accountId, wrote)
  const state = await pending?.catch((error: unknown) => {
    // agy's login changed even though a check after the write failed: drop what described the old one.
    if (switched.previous !== undefined) {
      if (target.runtime === 'host') {
        forgetAgyLogin(runtime)
      }
      void runtime
        .getUsageRateLimits?.()
        ?.refreshForAntigravityAccountChange(target, { outgoingAccountId: switched.previous })
        .catch(() => {})
    }
    throw error
  })
  if (!state) {
    return
  }
  const rateLimits = runtime.getUsageRateLimits?.()
  // Clears stale active bars synchronously before background cache seed + fetch so terminal handling never waits on Keychain I/O.
  void (
    switched.previous !== undefined
      ? rateLimits?.refreshForAntigravityAccountChange(target, {
          outgoingAccountId: switched.previous
        })
      : rateLimits?.syncAntigravityAccountsSnapshot(target)
  )?.catch(() => {})
  if (target.runtime === 'host') {
    // agy's login now verifiably holds it: chats a failed move held back follow at their next send.
    AGY_HOST_SELECTION.prepared({ key: accountId, target: accountId })
  }
  // Chats and terminals here run only on the host's agy; a WSL distro's run their own.
  if (target.runtime !== 'host' || switched.previous === undefined) {
    return state
  }
  // What chats listed belongs to the previous account; bump sign-in revision so open chats refresh.
  forgetAgyLogin(runtime)
  const currentSignIn = antigravityChatSignIn.get().value
  antigravityChatSignIn.set({
    ...currentSignIn,
    auth: currentSignIn.auth === 'signedOut' ? 'unknown' : currentSignIn.auth
  })
  const terminals = runtime.onAntigravityAccountSwitched({
    from: switched.previous,
    to: accountId,
    ...(guard ? { keepRunning: true } : {}),
    ...(movesRunningSessions ? { movesRunningSessions } : {}),
    ...(runningSessions ? { runningSessions } : {})
  })
  return guard ? state : { ...state, ...(await terminals) }
}
