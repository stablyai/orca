import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  offersOpenCodeProviders,
  type OpenCodeAgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  getManagedDataAccountService,
  type ManagedDataAccountService
} from '../../managed-data-accounts/service'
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

function requiredIntegrations(home: AgentSessionRecord['accountHome'], model: string | undefined) {
  const integration = modelIntegration('opencode', model)
  return integration
    ? [integration]
    : 'locator' in home && home.locator.kind === 'managed'
      ? home.locator.requiredIntegrations
      : undefined
}

export function replacementOpenCodeHome(
  settings: Pick<GlobalSettings, 'pausedAccounts' | 'accountCooldowns'>,
  model: string | undefined,
  home: AgentSessionRecord['accountHome'],
  service: Pick<
    ManagedDataAccountService,
    'list' | 'environmentForAccount'
  > = getManagedDataAccountService()
): OpenCodeAgentSessionAccountHome {
  const state = service.list('opencode')
  const { accounts, activeAccountId } = state
  const paused = readPausedAccountIds(settings, 'opencode')
  const required = requiredIntegrations(home, model)
  const now = Date.now()
  const eligible = accounts.filter(
    (account) =>
      offersOpenCodeProviders(account.integrations, required) &&
      !profileSkipReason(account, paused, settings.accountCooldowns?.opencode ?? {}, now)
  )
  const active = eligible.findIndex((account) => account.id === activeAccountId)
  if (active > 0) {
    eligible.unshift(...eligible.splice(active, 1))
  }
  for (const { id } of eligible) {
    try {
      service.environmentForAccount('opencode', id, state)
      return {
        kind: 'opencode',
        locator: { kind: 'managed', managedProfileId: id, requiredIntegrations: required }
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  return { kind: 'opencode', locator: { kind: 'unmanaged' } }
}

export async function stopOpenCodeChats(
  id: string,
  integrations: string[],
  host = getStructuredAgentSessionHost()
): Promise<void> {
  if (!host) {
    return
  }
  const active = (r: AgentSessionRecord) =>
    profileId(r) === id &&
    (r.lease.ownerProcess ||
      r.lease.claimStatus !== 'released' ||
      host.reads.agentRunning(r.sessionId) ||
      host.reads.startWindingDown(r.sessionId))
  const chats = host.deps.store.listRecords().filter((r) => profileId(r) === id)
  const matches = chats.filter(active)
  const unpicked = chats.filter((r) => !r.options?.model)
  const models = await Promise.all(
    unpicked.map(async ({ sessionId, lease, provider }) => {
      const live = host.reads.agentRunning(sessionId)
        ? await host.deps.adapter
            .readOptions?.({ sessionId, fence: lease.runtimeFence })
            .catch(() => undefined)
        : undefined
      if (live?.current.model) {
        return live.current.model
      }
      const saved = host.deps.modelCatalog?.snapshot({
        agent: provider,
        sessionId,
        inSessionWorkspace: true,
        savedOnly: true
      })
      return saved && saved.origin !== 'unknown'
        ? saved.models.find((m) => m.isDefault)?.id
        : undefined
    })
  )
  const failed = await stopStructuredChats(
    host,
    matches.map((r) => r.sessionId),
    (sessionId) => {
      const current = host.deps.store.getRecord(sessionId)
      return !!current && profileId(current) === id
    }
  )
  // Closing cancels startup before the acquisition finishes releasing its lease.
  await Promise.all(
    matches
      .filter(({ sessionId }) => host.reads.startWindingDown(sessionId))
      .map(({ sessionId }) =>
        withTimeout(host.reads.startAttemptsEnded(sessionId), 5_000, undefined)
      )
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
  await Promise.all(
    unpicked.map(async ({ sessionId }, index) => {
      const current = host.deps.store.getRecord(sessionId)
      if (!current || profileId(current) !== id || current.options?.model) {
        return
      }
      await host.deps.store.updateRecord(sessionId, {
        kind: 'opencode-profile-removed',
        id,
        integrations: requiredIntegrations(current.accountHome, models[index]) ?? integrations
      })
    })
  )
}
