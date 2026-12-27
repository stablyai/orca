import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { OpenCodeAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { modelIntegration } from '../../managed-data-accounts/profile-sign-in-marks'
import { profileSkipReason } from '../../managed-data-accounts/automatic-managed-data-account-switch'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { stopStructuredChats } from '../../runtime/agent-session/lifecycle/structured-agent-chat-stop'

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
  const active = (r: AgentSessionRecord) =>
    profileId(r) === id &&
    (r.lease.ownerProcess ||
      r.lease.claimStatus !== 'released' ||
      host.reads.agentStarting(r.sessionId))
  const matches = host.deps.store
    .listRecords()
    .filter((r) => active(r) || (loaded.has(r.sessionId) && profileId(r) === id))
  const failed = await stopStructuredChats(
    host,
    matches.map((r) => r.sessionId),
    (sessionId) => {
      const current = host.deps.store.getRecord(sessionId)
      return !!current && profileId(current) === id
    }
  )
  const blocked = matches.find(({ sessionId }) => {
    const current = host.deps.store.getRecord(sessionId)
    return sessionId === failed || !current || active(current)
  })
  if (blocked) {
    throw new Error(
      `Stop OpenCode chat “${blocked.conversationName || blocked.sessionId}” before removing this account.`
    )
  }
}
