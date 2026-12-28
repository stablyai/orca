import { applyStructuredChatWorkspaceTrust } from '../../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { resolveStructuredWorkerIdentityForSession } from './structured-worker-authority'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'

export function workerSessionPinnedAccountHome(
  record: AgentSessionRecord,
  db: OrchestrationDb | null,
  settings: Partial<Pick<GlobalSettings, 'codexManagedAccounts'>>
) {
  const accountId = workerSessionAccountId(record.sessionId, db, record.provider)
  if (!accountId) {
    return null
  }
  const home =
    record.provider === 'codex'
      ? settings.codexManagedAccounts?.find((account) => account.id === accountId)?.managedHomePath
      : getClaudeProfileRouter()?.accountHome(accountId)
  if (!home) {
    throw new Error(`Pinned worker account ${accountId} is unavailable on this host.`)
  }
  return { variable: record.provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR', path: home }
}

export function workerSessionAccountId(
  sessionId: string,
  db: OrchestrationDb | null,
  provider: string
): string | undefined {
  if (!db) {
    return undefined
  }
  const identity = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const resource = identity && db.workerTerminals.getWorkerTerminalResourceByHandle(identity.handle)
  const worker = resource && db.workerDispatches.getWorkerDispatch(resource.origin_dispatch_id)
  if (!worker) {
    return undefined
  }
  try {
    const options: unknown = JSON.parse(worker.start_options)
    return typeof options === 'object' &&
      options !== null &&
      'account' in options &&
      'agent' in options &&
      options.agent === provider &&
      typeof options.account === 'string' &&
      options.account.length > 0
      ? options.account
      : undefined
  } catch {
    return undefined
  }
}

export async function preparePinnedWorkerWorkspaceTrust(
  provider: string,
  codexHome: string,
  options: Omit<Parameters<typeof applyStructuredChatWorkspaceTrust>[1], 'codexHome'>
): Promise<void> {
  if (provider === 'codex') {
    await applyStructuredChatWorkspaceTrust('codex', { ...options, codexHome })
  }
}
