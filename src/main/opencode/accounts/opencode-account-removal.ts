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
  model: string | undefined,
  home: AgentSessionRecord['accountHome'],
  service = getManagedDataAccountService()
): OpenCodeAgentSessionAccountHome {
  const { accounts, activeAccountId } = service.list('opencode')
  const paused = readPausedAccountIds(settings, 'opencode')
  const integration = modelIntegration('opencode', model)
  const required = integration
    ? [integration]
    : 'locator' in home && home.locator.kind === 'managed'
      ? home.locator.requiredIntegrations
      : undefined
  const now = Date.now()
  const eligible = accounts.filter(
    (account) =>
      required?.every((key) => account.integrations.includes(key)) &&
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
      host.reads.agentRunning(r.sessionId))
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
      const model = models[index]
      await host.deps.store.updateRecord(
        sessionId,
        modelIntegration('opencode', model) && model
          ? {
              kind: 'ran-options',
              args: {
                sessionId,
                fence: current.lease.runtimeFence,
                model,
                options: { model },
                models: undefined,
                now: Date.now()
              }
            }
          : { kind: 'opencode-profile-removed', id, integrations }
      )
    })
  )
}
