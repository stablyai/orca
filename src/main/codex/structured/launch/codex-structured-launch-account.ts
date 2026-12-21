import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'
import { join } from 'node:path'
import { openSync, fstatSync, closeSync, constants } from 'node:fs'
import type { RuntimeConstructionDependencies } from '../../../runtime/construction/runtime-construction-dependencies'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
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
import { codexReplayAuthEpochForHome, codexAuthIdentityCurrent } from './codex-auth-epoch'
import {
  bindReplayAccountIdentity,
  hasReplayAccountIdentity,
  replayAccountIdentityCurrent
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-replay-identity'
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

function replayFileVersion(path: string): string | null {
  let descriptor: number | undefined
  let version: string | null = null
  try {
    descriptor = openSync(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0)
    )
    const file = fstatSync(descriptor, { bigint: true })
    if (file.isFile()) {
      version = fileStatSignature(file)
    }
  } catch (error) {
    version = isDefinitiveAbsence(error) ? 'absent' : null
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor)
      } catch {
        version = null
      }
    }
  }
  return version
}

type ReplayLaunch = { codexHome: string | null; env?: NodeJS.ProcessEnv; cwd?: string }
const replayHome = (launch: ReplayLaunch) =>
  launch.codexHome || launch.env?.CODEX_HOME || getSystemCodexHomePath()
export function codexReplayAccount(launch: ReplayLaunch): AgentSessionAccountHome {
  const path = replayHome(launch)
  const epoch = codexReplayAuthEpochForHome(path)
  const system = getSystemCodexHomePath()
  const files = [
    ...new Set([
      join(path, 'auth.json'),
      ...[path, system].flatMap((home) =>
        ['config.toml', 'hooks.json'].map((leaf) => join(home, leaf))
      )
    ])
  ]
  const versions = files.map(replayFileVersion)
  return bindReplayAccountIdentity(
    agentSessionAccountHome(CODEX_STRUCTURED_AGENT, path),
    () =>
      codexAuthIdentityCurrent(path, epoch) &&
      versions[0] !== 'absent' &&
      versions.every((version) => version !== null) &&
      files.every((file, index) => replayFileVersion(file) === versions[index]),
    launch.cwd
  )
}

export function codexReplayAccountMatches(
  fence: AgentSessionAccountHome,
  launch: ReplayLaunch
): boolean {
  return (
    replayAccountIdentityCurrent(fence) &&
    agentSessionAccountHomesEqual(
      fence,
      agentSessionAccountHome(CODEX_STRUCTURED_AGENT, replayHome(launch))
    )
  )
}

type PrepareHome = NonNullable<RuntimeConstructionDependencies['prepareCodexStructuredLaunch']>
export function fencedCodexLaunchPreparer(
  prepare: PrepareHome | null,
  fence?: AgentSessionAccountHome
): PrepareHome | null {
  if (!fence) {
    return prepare
  }
  if (!prepare) {
    throw launchAccountFencedError()
  }
  const assertHome = (path: string | null) => {
    if (!codexReplayAccountMatches(fence, { codexHome: path })) {
      throw launchAccountFencedError()
    }
  }
  return async (input) => {
    const home = await prepare({
      ...input,
      assertHome,
      reusePreparedLaunch: hasReplayAccountIdentity(fence)
    })
    assertHome(home)
    return home
  }
}
