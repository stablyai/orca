import type { LimitedAgyRecovery } from '../../../session-lifecycle/projection/antigravity-running-pane-move-types'
import { manualHostSelections } from '../../../../providers/accounts/host-account-mutation-queue'
import type { z } from 'zod'
import type { AgentUsageLimitsPart } from '../../../agent-session/agent-usage-limits-part'
import type { RuntimeAccountController } from '../../../agent-session/environment/runtime-account-controller'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { AntigravityAccountSelectParams } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import type { AntigravityAccountSelectResult } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'
import { antigravityChatSignIn } from '../../../../antigravity/chat/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../../../antigravity/chat/antigravity-chat-sign-in'
import { duringAccountSelection } from '../../../../antigravity/accounts/agy-restart-selection'
import { AGY_HOST_SELECTION } from '../../../../antigravity/accounts/agy-account-selection'
import { retireAgySharedServers } from '../../../../antigravity/login/agy-direct-login-revision'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  hostAgyInput,
  withAntigravityChatBackend,
  type AgyLaunchSettingsRuntime
} from './antigravity-chat-backend'
import { forgetAgyLogin } from './agy-login-change'
import { answerAntigravityTerminalsAsk } from './antigravity-terminals-ask-answer'
import type { AntigravityAccountService } from '../../../../antigravity/accounts/native-account-service'
import type {
  AntigravityAccountSwitchDetails,
  AntigravitySelectionGuard
} from '../../../../antigravity/credentials/native-account-selection-commit'
import { dismissAutomaticAccountSwitchCuts } from '../../../../../shared/settings/host-owned-settings'
import { HostCopyError } from '../../../../../shared/host-copy/host-copy-error'
type SelectionRuntime = { getUsageRateLimits: RuntimeAccountController['usageRateLimits'] } & Pick<
  AgentUsageLimitsPart,
  'onAntigravityAccountSwitched'
> &
  AgyLaunchSettingsRuntime
type AccountSelect = z.infer<typeof AntigravityAccountSelectParams>

// Picking the current account again does not advance the vault's choice revision.
let latestHostPick = 0

/** Selects a saved Antigravity account: agy's login now, chats at their next send, and the host's
 *  agy terminals per the running-sessions setting. */
export async function selectAntigravityAccount(
  params: AccountSelect,
  runtime: OrcaRuntimeService
): Promise<AntigravityAccountSelectResult> {
  const { target, accountId, answersAsk } = params
  const pick = target.runtime === 'host' && !answersAsk ? ++latestHostPick : latestHostPick
  const revision = AGY_HOST_SELECTION.choiceRevision
  const service = await getAntigravityAccountService(target)
  if (accountId === null && !service.usesPrivateAccounts) {
    throw new Error('Antigravity account was not found.')
  }
  if (answersAsk) {
    return answerAntigravityTerminalsAsk(runtime, target, accountId ?? '', service)
  }
  // The sign-in writes agy's login itself; a switch now would race it.
  if (target.runtime === 'host' && antigravitySignInHoldsNativeLogin()) {
    throw new HostCopyError('antigravitySigningInSelectLater')
  }
  if (accountId && service.usesPrivateAccounts) {
    const input = await hostAgyInput(runtime)
    const { checkAgyTerminalVersion, requireSavedAgyVersion } =
      await import('../../../../antigravity/antigravity-cli-version')
    if (input?.commandResolutionError) {
      throw input.commandResolutionError
    }
    if (
      !input ||
      !(await checkAgyTerminalVersion(input.command, input.prefixArgs ?? [], [], input.env))
    ) {
      requireSavedAgyVersion(null)
    }
    await service.prepareProfile(accountId)
  }
  if (
    service.usesPrivateAccounts &&
    (pick !== latestHostPick || revision !== AGY_HOST_SELECTION.choiceRevision)
  ) {
    const current = await service.listAccounts()
    return withAntigravityChatBackend(
      runtime,
      target,
      current.selectedAccountId ? await service.withSystemDefault(current) : current
    )
  }
  const { usageLimits } = runtime.parts
  const selection: SelectionRuntime = {
    requireStore: () => runtime.parts.host.requireStore(),
    getUsageRateLimits: () => runtime.parts.host.accounts.usageRateLimits(),
    onAntigravityAccountSwitched: (change) => usageLimits.onAntigravityAccountSwitched(change)
  }
  const result = await applyAntigravityAccountSelection(
    selection,
    service,
    params,
    undefined,
    () => {
      const store = runtime.parts.host.requireStore()
      const settings = store?.getSettings()
      if (store && settings) {
        store.updateSettings?.(dismissAutomaticAccountSwitchCuts(settings, ['antigravity']))
        const done = manualHostSelections.get(store)?.('antigravity', accountId)
        const terminal =
          done && usageLimits.getAutomaticSwitchRuntime().adapters.get('antigravity')?.terminal
        return terminal && { terminal, done }
      }
      return undefined
    }
  )
  return {
    ...result,
    ...(await withAntigravityChatBackend(runtime, target, await service.withSystemDefault(result)))
  }
}
export async function applyAntigravityAccountSelection(
  runtime: SelectionRuntime,
  service: AntigravityAccountService,
  { target, accountId, movesRunningSessions, runningSessions }: AccountSelect,
  guard?: AntigravitySelectionGuard,
  onPersonMovedHost?: () => LimitedAgyRecovery | undefined
): Promise<AntigravityAccountSelectResult> {
  // Undefined until agy's login is written; then the selection/login it replaced (read in the same serialized step).
  const switched: {
    previous?: string | null
    outgoingAccountId?: string | null
    previousSelected?: string | null
    wroteNative?: boolean
  } = {}
  const wrote = (previous: string | null, details?: AntigravityAccountSwitchDetails) => {
    switched.previous = previous
    switched.outgoingAccountId = details ? details.displacedNativeAccountId : previous
    switched.previousSelected = details ? details.previousSelectedAccountId : previous
    switched.wroteNative = details?.wroteNative === true
  }
  const rateLimits = runtime.getUsageRateLimits?.()
  const select = () => service.selectAccount(accountId, wrote, guard)
  const selection =
    target.runtime === 'host'
      ? duringAccountSelection(select, () => switched.wroteNative === true)
      : select()
  const state = await selection.catch((error: unknown) => {
    const from = switched.previous
    if (from !== undefined) {
      if (target.runtime === 'host') {
        if (switched.wroteNative && accountId) {
          AGY_HOST_SELECTION.notePendingRepair(accountId, from)
          retireAgySharedServers('all')
        }
        forgetAgyLogin(runtime)
        if (guard) {
          void runtime.onAntigravityAccountSwitched({ from, to: null, keepRunning: true })
        }
      }
      void rateLimits
        ?.refreshForAntigravityAccountChange(target, {
          outgoingAccountId: switched.outgoingAccountId,
          ...(guard ? { skipFetch: true } : {})
        })
        .catch(() => {})
    }
    throw error
  })
  const repairedSameSelection =
    switched.wroteNative === true && switched.previousSelected === accountId
  const pendingRepair =
    target.runtime === 'host' && AGY_HOST_SELECTION.hasPendingRepair(accountId ?? '')
  const repairingHost = target.runtime === 'host' && (repairedSameSelection || pendingRepair)
  const offAccountHost =
    target.runtime === 'host' &&
    !guard &&
    !repairingHost &&
    switched.previous === undefined &&
    hasOffAccountHostAgySession(accountId ?? '')
  if (
    target.runtime === 'host' &&
    (repairingHost || switched.previous !== undefined || offAccountHost)
  ) {
    // Retire pooled servers BEFORE notifying selection listeners so idle chats on drained pre-repair
    // servers (including B-labelled ones) release in the single selection sweep without duplicate scans.
    retireAgySharedServers(repairingHost ? 'all' : { exceptAccountKey: accountId ?? '' })
  }
  const verified =
    target.runtime === 'host'
      ? AGY_HOST_SELECTION.noteVerifiedLogin(accountId ?? '', {
          repaired: repairedSameSelection,
          reconcileOffAccount: offAccountHost
        })
      : { repaired: false }
  const repaired = verified.repaired
  const changed = switched.previous !== undefined || repaired
  const terminalFrom =
    switched.previous !== undefined ? switched.previous : (verified.pendingFrom ?? null)
  // Clears stale active bars synchronously before background cache seed + fetch so terminal handling never waits on Keychain I/O.
  void (
    changed
      ? rateLimits?.refreshForAntigravityAccountChange(target, {
          outgoingAccountId:
            switched.previous !== undefined
              ? switched.outgoingAccountId
              : (verified.pendingFrom ?? null),
          ...(guard ? { skipFetch: true } : {})
        })
      : rateLimits?.syncAntigravityAccountsSnapshot(target)
  )?.catch(() => {})
  // Chats and terminals here run only on the host's agy; a WSL distro's run their own.
  if (target.runtime !== 'host' || !changed) {
    return state
  }
  const picked = switched.previousSelected !== undefined && switched.previousSelected !== accountId
  const recovering = picked && onPersonMovedHost?.()
  // What chats listed belongs to the previous account; bump sign-in revision so open chats refresh.
  forgetAgyLogin(runtime)
  const currentSignIn = antigravityChatSignIn.get().value
  antigravityChatSignIn.set({
    ...currentSignIn,
    auth: currentSignIn.auth === 'signedOut' ? 'unknown' : currentSignIn.auth
  })
  const terminals = runtime.onAntigravityAccountSwitched({
    from: terminalFrom,
    ...(recovering ? { recoverLimited: recovering } : {}),
    to: accountId,
    ...(repaired ? { repair: true as const } : {}),
    ...(guard ? { keepRunning: true } : {}),
    ...(movesRunningSessions ? { movesRunningSessions } : {}),
    ...(runningSessions ? { runningSessions } : {})
  })
  return guard ? state : { ...state, ...(await terminals) }
}

function hasOffAccountHostAgySession(accountId: string): boolean {
  if (AGY_HOST_SELECTION.hasOtherAccountRunning(accountId)) {
    return true
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return false
  }
  return host.loadedSessionIds().some((id) => {
    const conversation = host.deps.store.getConversation(id)
    if (conversation?.provider !== 'antigravity' || conversation.location.wslDistro !== null) {
      return false
    }
    const key = host.reads.childAccountKey(id)
    return key !== undefined && key !== accountId
  })
}
