// A turn that succeeds on a saved account is evidence it has room again.
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import { clearFallbackCooldownAfterSuccess } from '../../../../shared/settings/account-fallback-cooldowns'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

type SucceededRecord = Pick<AgentSessionRecord, 'provider' | 'launchedAccount' | 'location'>

/** Ends the cooldown Orca guessed for the account a turn just succeeded on. */
export function noteTurnSucceededOnAccount(
  settings: () => Partial<Pick<GlobalSettings, 'accountCooldowns' | 'accountFallbackCooldowns'>>,
  updateSettings: ((patch: Partial<GlobalSettings>) => void) | undefined
): (record: SucceededRecord, succeededAt: number) => void {
  return (record, succeededAt) => {
    const { provider, launchedAccount } = record
    if ((provider !== 'claude' && provider !== 'codex') || record.location.wslDistro !== null) {
      return
    }
    // Why: a system-default launch names no saved account; its cooldown sits under the sentinel.
    const key =
      launchedAccount?.accountId ??
      (launchedAccount?.route === 'system' ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider] : undefined)
    if (key === undefined) {
      return
    }
    const patch = clearFallbackCooldownAfterSuccess(settings(), provider, key, succeededAt)
    if (patch) {
      updateSettings?.(patch)
    }
  }
}

export function subscribeAccountRecoveryFeed(
  host: Pick<StructuredAgentSessionHost, 'subscribeTurnCompletions'>,
  store: { hostId: string; getRecord: (sessionId: string) => AgentSessionRecord | null },
  noteTurnSucceeded: ((record: AgentSessionRecord, succeededAt: number) => void) | undefined
): void {
  if (!noteTurnSucceeded) {
    return
  }
  host.subscribeTurnCompletions({
    id: 'host-account-recovery',
    emit: (event) => {
      if (event.type !== 'completion' || event.completion.outcome !== 'success') {
        return
      }
      const record = store.getRecord(event.completion.sessionId)
      if (record?.location.executionHostId === store.hostId) {
        noteTurnSucceeded(record, event.completion.completedAt)
      }
    }
  })
}
