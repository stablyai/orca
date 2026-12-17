import {
  agentSessionAccountHome,
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome,
  type AgentSessionLaunchedAccountRoute
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  applyStructuredChatWorkspaceTrust,
  structuredChatWorkspaceTrustDecision,
  type AgentWorkspaceTrustRepoLookup
} from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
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

type CodexAccountSettingsSlice = Partial<
  Pick<
    GlobalSettings,
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
    | 'codexManagedAccounts'
    | 'agentWorkspaceTrustEnabled'
  >
>

function explicitTargetError(message: string): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(message), { reason: 'launchPreparationFailed' })
}

function sameCodexAccountIdentity(
  before: CodexManagedAccount,
  after: CodexManagedAccount | undefined
): boolean {
  return (
    after !== undefined &&
    after.managedHomeRuntime !== 'wsl' &&
    after.id === before.id &&
    after.email === before.email &&
    after.managedHomePath === before.managedHomePath &&
    after.createdAt === before.createdAt &&
    after.lastAuthenticatedAt === before.lastAuthenticatedAt &&
    (after.providerAccountId ?? null) === (before.providerAccountId ?? null) &&
    (after.workspaceAccountId ?? null) === (before.workspaceAccountId ?? null)
  )
}

export function classifyPreparedCodexLaunchAccount(
  home: AgentSessionAccountHome,
  hostIdBefore: string | null | undefined,
  settings: CodexAccountSettingsSlice,
  targetAccountId?: string | null,
  expectedBefore?: CodexManagedAccount
): CodexPreparedLaunchAccount {
  const path = requireLegacyAgentSessionAccountHome(home).path
  const same = (other: string) =>
    normalizeRuntimePathForComparison(path) === normalizeRuntimePathForComparison(other)
  const hostAccounts = (settings.codexManagedAccounts ?? []).filter(
    (a) => a.managedHomeRuntime !== 'wsl'
  )
  const owners = hostAccounts.filter((a) => same(a.managedHomePath))
  if (targetAccountId !== undefined) {
    if (targetAccountId === null) {
      if (owners.length === 0 && same(getSystemCodexHomePath())) {
        return { home, route: 'system' }
      }
      throw explicitTargetError('Explicit Codex system default target could not be verified.')
    }
    if (
      owners.length === 1 &&
      owners[0].id === targetAccountId &&
      (!expectedBefore || sameCodexAccountIdentity(expectedBefore, owners[0]))
    ) {
      return { home, route: 'managed', accountId: targetAccountId }
    }
    throw explicitTargetError('Explicit Codex account target could not be verified.')
  }
  const hostId = normalizeCodexRuntimeSelection(settings).host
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

/** Fail closed whenever an explicit Codex target did not resolve to that exact verified route. */
export function assertExplicitCodexLaunchAccount(
  targetAccountId: string | null,
  binding: CodexLaunchAccountBinding,
  passive?: boolean
): void {
  if (passive) {
    throw explicitTargetError('Explicit Codex account target cannot use passive relay rebind.')
  }
  const ok =
    targetAccountId === null
      ? binding.route === 'system' && Boolean(binding.codexHome)
      : binding.route === 'managed' &&
        binding.accountId === targetAccountId &&
        Boolean(binding.codexHome)
  if (!ok) {
    throw explicitTargetError('Explicit Codex account target could not be verified.')
  }
}

/** Prepare one explicit host Codex target without reading or changing selected-host or non-Codex caches. */
export async function prepareExplicitCodexLaunchAccountHome(input: {
  record: Pick<AgentSessionRecord, 'provider' | 'location'>
  launchDirectory: string
  targetAccountId: string | null
  store: AgentWorkspaceTrustRepoLookup & { getSettings: () => CodexAccountSettingsSlice }
  launchEnv: NodeJS.ProcessEnv
  prepareCodexLaunchHome:
    | ((args: {
        launchEnv: NodeJS.ProcessEnv
        targetAccountId?: string | null
      }) => string | null | Promise<string | null>)
    | null
}): Promise<CodexPreparedLaunchAccount> {
  const { record, launchDirectory, targetAccountId, store, launchEnv, prepareCodexLaunchHome } =
    input
  if (
    record.provider !== 'codex' ||
    record.location.wslDistro !== null ||
    !prepareCodexLaunchHome
  ) {
    throw explicitTargetError('Explicit Codex account target is unsupported on this host.')
  }
  let before: CodexManagedAccount | undefined
  if (targetAccountId !== null) {
    before =
      targetAccountId.length > 0 && targetAccountId.trim() === targetAccountId
        ? (store.getSettings().codexManagedAccounts ?? []).find(
            (account) => account.id === targetAccountId && account.managedHomeRuntime !== 'wsl'
          )
        : undefined
    if (!before) {
      throw explicitTargetError('Explicit Codex account target is missing or unsupported.')
    }
  }
  const resolved = await prepareCodexLaunchHome({ launchEnv, targetAccountId })
  const systemHome = getSystemCodexHomePath()
  let codexHome: string
  if (targetAccountId === null) {
    const trimmed = resolved?.trim() ?? ''
    if (
      trimmed &&
      normalizeRuntimePathForComparison(trimmed) !== normalizeRuntimePathForComparison(systemHome)
    ) {
      throw explicitTargetError('Explicit Codex system default target resolved to another home.')
    }
    codexHome = systemHome
  } else {
    const trimmed = resolved?.trim() ?? ''
    if (!trimmed) {
      throw explicitTargetError('Explicit Codex account target home could not be prepared.')
    }
    codexHome = trimmed
  }
  await applyStructuredChatWorkspaceTrust('codex', {
    workspacePath: launchDirectory,
    launchEnv,
    wslDistro: null,
    codexHome,
    settings: store.getSettings(),
    repoDecision: structuredChatWorkspaceTrustDecision(record.location, store)
  })
  const home = agentSessionAccountHome(CODEX_STRUCTURED_AGENT, codexHome)
  return classifyPreparedCodexLaunchAccount(
    home,
    targetAccountId,
    store.getSettings(),
    targetAccountId,
    before
  )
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
