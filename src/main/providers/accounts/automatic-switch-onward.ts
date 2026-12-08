import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  automaticAccountSwitchAfter,
  readAutomaticAccountSwitchHandledCuts,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import {
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { hostSelectionId } from './host-account-mutation-queue'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import type { AutomaticSwitchAdapter, AutomaticSwitchProvider } from './automatic-switch-adapter'

export const automaticSwitchOutMarker = (cutId: string, accountId: string): string =>
  `${cutId}:out:${accountId}`

export const countAutomaticSwitchOutMarkers = (handled: ReadonlySet<string>, cutId: string) =>
  [...handled].filter((entry) => entry.startsWith(`${cutId}:out:`)).length

export function isSignedOutContinueBlockedOnHost(
  settings: AutomaticAccountSwitchSettings,
  provider: AutomaticAccountSwitchProvider,
  selectedId: string | null | undefined,
  authAt: number,
  signedOutAt: number,
  failedAccountId: string | undefined,
  cutId: string
): boolean {
  if (failedAccountId !== undefined) {
    return selectedId === failedAccountId && authAt <= signedOutAt
  }
  const handled = readAutomaticAccountSwitchHandledCuts(settings, provider)
  return (
    authAt <= signedOutAt &&
    automaticAccountSwitchAfter(settings, provider) < signedOutAt &&
    !(
      selectedId &&
      countAutomaticSwitchOutMarkers(handled, cutId) > 0 &&
      !handled.has(automaticSwitchOutMarker(cutId, selectedId))
    )
  )
}

export function onwardAdapterMethods(
  provider: OrderedAccountProvider | 'antigravity',
  settings: () => AccountSwitchSettings,
  launchAccountId?: (record: AgentSessionRecord) => string | undefined
): Pick<AutomaticSwitchAdapter, 'holdsAcquire' | 'isSignedOutContinueBlocked'> {
  if (provider === 'antigravity') {
    return {
      holdsAcquire: true,
      isSignedOutContinueBlocked: (record, signedOutAt, failedId, cutId) => {
        const selectedId = launchAccountId?.(record)
        const authAt = (selectedId ? AGY_HOST_SELECTION.updatedAt(selectedId) : undefined) ?? 0
        return isSignedOutContinueBlockedOnHost(
          settings(),
          'antigravity',
          selectedId,
          authAt,
          signedOutAt,
          failedId,
          cutId
        )
      }
    }
  }
  const list = (s: AccountSwitchSettings) =>
    provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
  return {
    isSignedOutContinueBlocked: (_record, signedOutAt, failedId, cutId) => {
      const s = settings()
      const selectedId = hostSelectionId(provider, s)
      const authAt = list(s)?.find((a) => a.id === selectedId)?.lastAuthenticatedAt ?? 0
      return isSignedOutContinueBlockedOnHost(
        s,
        provider,
        selectedId,
        authAt,
        signedOutAt,
        failedId,
        cutId
      )
    }
  }
}

export function isSignedOutContinueAllowed(
  host: {
    store: { getRecord: (id: string) => AgentSessionRecord | null }
    usageLimitAutoContinue?: {
      automaticSwitchAdapters?: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
      launchAccountId?: (record: AgentSessionRecord) => string | undefined
    }
  },
  id: string,
  cut: HostUsageLimitCut
): boolean {
  if (!cut.signedOut) {
    return true
  }
  const record = host.store.getRecord(id)
  if (!record) {
    return false
  }
  const failedAccountId = usageLimitCutLaunch(record.launchedAccount, cut.signedOut.fence).accountId
  const adapter = host.usageLimitAutoContinue?.automaticSwitchAdapters?.get(record.provider)
  if (adapter?.isSignedOutContinueBlocked) {
    const cutId = `${id}:${usageLimitContinueIdentity(cut)}`
    return !adapter.isSignedOutContinueBlocked(record, cut.signedOut.at, failedAccountId, cutId)
  }
  return (
    failedAccountId === undefined ||
    host.usageLimitAutoContinue?.launchAccountId?.(record) !== failedAccountId
  )
}
