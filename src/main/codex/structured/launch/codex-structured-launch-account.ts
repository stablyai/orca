import {
  agentSessionAccountHome,
  agentSessionAccountHomesEqual,
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome,
  type AgentSessionLaunchedAccountRoute
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import type { AgentSessionLaunchAccountProof } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import type {
  CodexAppServerConnection,
  CodexLaunchAccountBinding
} from '../../app-server/codex-app-server-connection-types'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'

export type CodexPreparedLaunchAccount = {
  home: AgentSessionAccountHome
  route: AgentSessionLaunchedAccountRoute
  accountId?: string
}

export function classifyPreparedCodexLaunchAccount(
  home: AgentSessionAccountHome,
  hostIdBefore: string | null | undefined,
  settings: Partial<
    Pick<
      GlobalSettings,
      | 'activeCodexManagedAccountId'
      | 'activeCodexManagedAccountIdsByRuntime'
      | 'codexManagedAccounts'
    >
  >
): CodexPreparedLaunchAccount {
  const path = requireLegacyAgentSessionAccountHome(home).path
  const hostId = normalizeCodexRuntimeSelection(settings).host
  const same = (other: string) =>
    normalizeRuntimePathForComparison(path) === normalizeRuntimePathForComparison(other)
  const hostAccounts = (settings.codexManagedAccounts ?? []).filter(
    (a) => a.managedHomeRuntime !== 'wsl'
  )
  const owners = hostAccounts.filter((a) => same(a.managedHomePath))
  if (hostId !== null && hostId === hostIdBefore) {
    if (owners.length === 1 && owners[0].id === hostId) {
      return { home, route: 'managed', accountId: hostId }
    }
  } else if (
    hostId === null &&
    hostIdBefore === null &&
    owners.length === 0 &&
    same(getSystemCodexHomePath())
  ) {
    return { home, route: 'system' }
  }
  return { home, route: 'unknown' }
}

export function verifyCodexLaunchAccountBinding(
  prepared: CodexPreparedLaunchAccount | null,
  codexHome: string
): CodexLaunchAccountBinding {
  const preparedPath = prepared ? requireLegacyAgentSessionAccountHome(prepared.home).path : null
  if (
    prepared &&
    preparedPath &&
    codexHome &&
    normalizeRuntimePathForComparison(codexHome) === normalizeRuntimePathForComparison(preparedPath)
  ) {
    return {
      route: prepared.route,
      ...(prepared.accountId ? { accountId: prepared.accountId } : {}),
      codexHome
    }
  }
  return { route: 'unknown', codexHome: codexHome || null }
}

export function codexRunAccount(
  launch: { codexHome: string | null; launchAccount?: CodexLaunchAccountBinding },
  connection?: Pick<CodexAppServerConnection, 'relay' | 'launchAccount'>
): AgentSessionLaunchAccountProof {
  if (connection?.relay?.reattached === true || connection?.relay?.rebuilt === true) {
    return { kind: 'kept' }
  }
  const binding = connection?.launchAccount ?? launch.launchAccount
  const codexHome = binding?.codexHome ?? launch.codexHome
  const route = binding?.route ?? 'unknown'
  return {
    kind: 'fresh',
    route,
    ...(codexHome
      ? { accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, codexHome) }
      : {}),
    ...(route === 'managed' && binding?.accountId ? { accountId: binding.accountId } : {})
  }
}

/** A fenced start spawns only on its fence's home; a launch naming none runs on the system default. */
export function codexLaunchOutsideFence(
  launch: { codexHome: string | null; launchAccount?: CodexLaunchAccountBinding },
  fence: AgentSessionAccountHome | undefined
): boolean {
  const home = launch.launchAccount?.codexHome ?? launch.codexHome ?? getSystemCodexHomePath()
  const launched = agentSessionAccountHome(CODEX_STRUCTURED_AGENT, home)
  return fence !== undefined && !agentSessionAccountHomesEqual(launched, fence)
}
