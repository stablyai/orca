import { createHash } from 'node:crypto'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentModelCatalogSessionAccess,
  AgentModelCatalogStore
} from './agent-model-catalog-store'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

/** Key by agent, account, host and optional project scope; later probes repair login/version drift. */
export type AgentModelCatalogIdentity = {
  agent: string
  /** Native host uses null; each WSL distro has its own CLI. */
  wslDistro: string | null
  /** Include only for catalogs whose membership varies by folder. */
  folder?: string
  /** Project whose environment/config scopes this catalog. */
  projectId?: string
  /** Non-local execution host; local is the default host. */
  executionHostId?: string
} & (
  | { accountHomeVariable: string; accountHomePath: string; accountHome?: never }
  | { accountHome: AgentSessionAccountHome; accountHomeVariable?: never; accountHomePath?: never }
)

export function agentModelCatalogFingerprint(identity: AgentModelCatalogIdentity): string {
  const account = identity.accountHome
  const parts = account
    ? isLegacyAgentSessionAccountHome(account)
      ? [account.variable, account.path]
      : [account.kind, account.locator]
    : [identity.accountHomeVariable, identity.accountHomePath]
  const host =
    identity.executionHostId && identity.executionHostId !== 'local'
      ? identity.executionHostId
      : undefined
  return createHash('sha256')
    .update(
      JSON.stringify([
        identity.agent,
        ...parts,
        identity.wslDistro ?? '',
        ...(identity.folder ? [identity.folder] : []),
        ...(identity.projectId ? [identity.projectId] : []),
        ...(host ? [host] : [])
      ])
    )
    .digest('hex')
}

/** The catalog of the account in `record.accountHome`; a session's reads and saves pass the account
 *  it runs on there, which differs from the one it was created under once the selection moved. */
export function agentModelCatalogIdentityForRecord(
  record: Pick<AgentSessionRecord, 'provider' | 'accountHome' | 'location'>
): AgentModelCatalogIdentity {
  return {
    agent: record.provider,
    accountHome: record.accountHome,
    wslDistro: record.location.wslDistro,
    executionHostId: record.location.executionHostId
  }
}

export function agentModelCatalogFingerprintForRecord(
  record: Pick<AgentSessionRecord, 'provider' | 'accountHome' | 'location'>,
  folder?: string,
  projectId?: string
): string {
  return agentModelCatalogFingerprint({
    ...agentModelCatalogIdentityForRecord(record),
    folder,
    ...(projectId ? { projectId } : {})
  })
}

/** A chat keys by the account pinned at launch; native probes cannot list a WSL-pinned one. */
export function recordCatalogKey(
  record: Pick<AgentSessionRecord, 'provider' | 'accountHome' | 'location'>,
  folder?: string,
  projectId?: string
): { fingerprint: string; accountHome: AgentSessionRecord['accountHome'] | null } {
  return {
    fingerprint: agentModelCatalogFingerprintForRecord(record, folder, projectId),
    accountHome:
      record.location.executionHostId === 'local' && record.location.wslDistro === null
        ? record.accountHome
        : null
  }
}

/** Per-spawn store access; supported structured adapters require native execution. */
export function agentModelCatalogSessionAccess(
  store: AgentModelCatalogStore | undefined,
  agent: { agent: string; accountHomeVariable: string },
  accountHomePath: string | null
): AgentModelCatalogSessionAccess | undefined {
  if (!store || !accountHomePath) {
    return undefined
  }
  return {
    store,
    fingerprint: agentModelCatalogFingerprint({
      agent: agent.agent,
      accountHomeVariable: agent.accountHomeVariable,
      accountHomePath,
      wslDistro: null
    }),
    accountHomePath
  }
}

export function agentModelCatalogScopeFingerprint(
  account: string,
  cwd: string,
  invocation: unknown = null
): string {
  return createHash('sha256')
    .update(JSON.stringify([account, cwd, invocation]))
    .digest('hex')
}
