import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { OpenCodeAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { modelIntegration } from '../../managed-data-accounts/profile-sign-in-marks'
import { profileSkipReason } from '../../managed-data-accounts/automatic-managed-data-account-switch'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

function profileId(record: AgentSessionRecord) {
  const home = record.accountHome
  return (record.provider === 'opencode' || record.provider === 'opencode2') &&
    isNativeLocalLocation(record.location) &&
    'locator' in home &&
    home.locator.kind === 'managed'
    ? home.locator.managedProfileId.toLowerCase()
    : undefined
}

export function openCodeProfileStatus(record: AgentSessionRecord) {
  const id = profileId(record)
  return id ? getManagedDataAccountService().openCodeProfileStatus(id) : undefined
}

export function replacementOpenCodeHome(
  settings: Pick<GlobalSettings, 'pausedAccounts' | 'accountCooldowns'>,
  model?: string
): OpenCodeAgentSessionAccountHome {
  const service = getManagedDataAccountService()
  const { accounts, activeAccountId } = service.list('opencode')
  const paused = readPausedAccountIds(settings, 'opencode')
  const integration = modelIntegration('opencode', model)
  const now = Date.now()
  const eligible = accounts.filter(
    (account) =>
      (!integration || account.integrations.includes(integration)) &&
      !profileSkipReason(account, paused, settings.accountCooldowns?.opencode ?? {}, now)
  )
  const selected = eligible.find((account) => account.id === activeAccountId) ?? eligible[0]
  if (!selected) {
    return { kind: 'opencode', locator: { kind: 'unmanaged' } }
  }
  service.environmentForAccount('opencode', selected.id)
  return { kind: 'opencode', locator: { kind: 'managed', managedProfileId: selected.id } }
}

export async function stopOpenCodeChats(
  id: string,
  host = getStructuredAgentSessionHost()
): Promise<void> {
  if (!host) {
    return
  }
  const loaded = new Set([...host.loadedSessionIds(), ...host.startingSessionIds()])
  const matches = host.deps.store
    .listRecords()
    .filter(
      (record) =>
        profileId(record) === id &&
        (loaded.has(record.sessionId) ||
          record.lease.ownerProcess ||
          record.lease.claimStatus !== 'released')
    )
  for (const { sessionId } of matches) {
    await host.close(sessionId, 'evict', {
      evictedBy: 'managed-agent-stop',
      admit: () => {
        const record = host.deps.store.getRecord(sessionId)
        return !!record && profileId(record) === id
      }
    })
    const current = host.deps.store.getRecord(sessionId)
    if (
      !current ||
      (profileId(current) === id &&
        (current.lease.ownerProcess ||
          current.lease.claimStatus !== 'released' ||
          host.reads.agentStarting(sessionId)))
    ) {
      throw new Error('An OpenCode chat is still running on this account. Stop it and try again.')
    }
  }
}
