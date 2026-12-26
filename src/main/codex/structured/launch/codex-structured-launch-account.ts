import type { StructuredAgentLaunchBasis } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { NamedPreparation } from '../../../codex-accounts/runtime-home/routing/named-codex-launch-home'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'
import { join } from 'node:path'
import { open, type FileHandle } from 'node:fs/promises'
import { constants } from 'node:fs'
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
import type * as connections from '../../app-server/codex-app-server-connection-types'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { codexReplayAuthEpochForHome, codexAuthIdentityCurrent } from './codex-auth-epoch'
import * as replay from '../../../native-chat/agent-session-wire/startup/structured-agent-session-replay-identity'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'
import { codexRefillLogin, currentCodexLogin } from './codex-refill-login'

export type NamedCheck = Pick<CodexPreparedLaunchAccount, 'checkNamed'>
export type CodexPreparedLaunchAccount = {
  refill?: connections.CodexLaunchAccountBinding['refill']
  home: AgentSessionAccountHome
  route: AgentSessionLaunchedAccountRoute
  accountId?: string
  checkNamed?: () => Promise<void>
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
      const refill = codexRefillLogin(owners[0])
      const verified = refill && currentCodexLogin(path, hostId) === refill.login
      return { home, route: 'managed', accountId: hostId, ...(verified && { refill }) }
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
): connections.CodexLaunchAccountBinding {
  const preparedPath = prepared ? requireLegacyAgentSessionAccountHome(prepared.home).path : null
  if (
    prepared &&
    preparedPath &&
    codexHome &&
    normalizeRuntimePathForComparison(codexHome) === normalizeRuntimePathForComparison(preparedPath)
  ) {
    return {
      route: prepared.route,
      ...(prepared.refill && { refill: prepared.refill }),
      ...(prepared.accountId ? { accountId: prepared.accountId } : {}),
      codexHome
    }
  }
  return { route: 'unknown', codexHome: codexHome || null }
}

export function codexRunAccount(
  launch: {
    codexHome: string | null
    launchAccount?: connections.CodexLaunchAccountBinding
    checkNamed?: () => Promise<void>
  },
  connection?: Pick<connections.CodexAppServerConnection, 'relay' | 'launchAccount'>
): AgentSessionLaunchAccountProof {
  if (connection?.relay?.reattached === true || connection?.relay?.rebuilt === true) {
    return { kind: 'kept' }
  }
  const binding = connection?.launchAccount ?? launch.launchAccount
  const codexHome = launch.checkNamed
    ? binding?.codexHome
    : (binding?.codexHome ?? launch.codexHome)
  const route = binding?.route ?? 'unknown'
  return {
    kind: 'fresh',
    ...(launch.checkNamed ? { preparedCodexHome: launch.codexHome } : {}),
    route,
    ...(codexHome
      ? { accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, codexHome) }
      : {}),
    ...(route === 'managed' && binding?.accountId ? { accountId: binding.accountId } : {})
  }
}

async function replayFileVersion(path: string): Promise<string | null> {
  let handle: FileHandle | undefined
  let version: string | null = null
  try {
    handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0)
    )
    const file = await handle.stat({ bigint: true })
    if (file.isFile()) {
      version = fileStatSignature(file)
    }
  } catch (error) {
    version = isDefinitiveAbsence(error) ? 'absent' : null
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close()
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

export function codexAcquireReplayAccount(
  launch: ReplayLaunch,
  acquire: { accountFence?: AgentSessionAccountHome; startedFor?: string }
): Promise<AgentSessionAccountHome> | AgentSessionAccountHome {
  if (acquire.accountFence) {
    return acquire.accountFence
  }
  return acquire.startedFor !== undefined
    ? codexReplayAccount(launch)
    : replay.bindReplayAccountIdentity(
        agentSessionAccountHome(CODEX_STRUCTURED_AGENT, replayHome(launch)),
        () => false,
        launch.cwd
      )
}

export async function codexReplayAccount(launch: ReplayLaunch): Promise<AgentSessionAccountHome> {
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
  const versions = codexAuthIdentityCurrent(path, epoch)
    ? await Promise.all(files.map(replayFileVersion))
    : null
  return replay.bindReplayAccountIdentity(
    agentSessionAccountHome(CODEX_STRUCTURED_AGENT, path),
    async () => {
      if (
        !versions ||
        !codexAuthIdentityCurrent(path, epoch) ||
        versions[0] === 'absent' ||
        versions.some((version) => version === null)
      ) {
        return false
      }
      const current = await Promise.all(files.map(replayFileVersion))
      return (
        codexAuthIdentityCurrent(path, epoch) &&
        current.every((version, index) => version === versions[index])
      )
    },
    launch.cwd
  )
}

export async function codexReplayAccountMatches(
  fence: AgentSessionAccountHome,
  launch: ReplayLaunch
): Promise<boolean> {
  if (
    !agentSessionAccountHomesEqual(
      fence,
      agentSessionAccountHome(CODEX_STRUCTURED_AGENT, replayHome(launch))
    )
  ) {
    return false
  }
  return replay.replayAccountIdentityCurrent(fence)
}

type PrepareHome = NonNullable<RuntimeConstructionDependencies['prepareCodexStructuredLaunch']>
export function fencedCodexLaunchPreparer(
  prepare: PrepareHome | null,
  fence?: AgentSessionAccountHome,
  named?: NamedPreparation
): PrepareHome | null {
  if (named) {
    const base = prepare
    if (!base) {
      throw launchAccountFencedError()
    }
    prepare = async (input) => {
      const path = await base({
        ...input,
        targetAccount: named.targetAccount,
        onVerified: named.onVerified
      })
      await named.verify(path)
      return path
    }
  }
  if (!fence) {
    return prepare
  }
  if (!prepare) {
    throw launchAccountFencedError()
  }
  const assertHome = async (path: string | null) => {
    if (!(await codexReplayAccountMatches(fence, { codexHome: path }))) {
      throw launchAccountFencedError()
    }
  }
  return async (input) => {
    const home = await prepare({
      ...input,
      assertHome,
      reusePreparedLaunch: replay.hasReplayAccountIdentity(fence)
    })
    await assertHome(home)
    return home
  }
}

export async function resolvePreparedAccount(
  basis: StructuredAgentLaunchBasis,
  selection: AgentSessionAccountHome | CodexPreparedLaunchAccount | null | undefined,
  environment?: NodeJS.ProcessEnv
) {
  const prepared = selection && 'home' in selection ? selection : null
  if (basis.targetAccount && !prepared?.checkNamed) {
    throw launchAccountFencedError()
  }
  const selectedHome = selection && 'home' in selection ? selection.home : selection
  const accountHome = requireLegacyAgentSessionAccountHome(selectedHome ?? basis.record.accountHome)
  const codexHome = accountHome.path || environment?.CODEX_HOME || getSystemCodexHomePath()
  if (
    basis.accountFence &&
    (!selection || !(await codexReplayAccountMatches(basis.accountFence, { codexHome })))
  ) {
    throw launchAccountFencedError()
  }
  const launchAccount = verifyCodexLaunchAccountBinding(prepared, codexHome)
  const checkNamed = prepared?.checkNamed
  const target = basis.targetAccount
  if (target) {
    if (
      !checkNamed ||
      !target.current() ||
      basis.start?.current() === false ||
      (target.accountId === null
        ? launchAccount.route !== 'system'
        : launchAccount.route !== 'managed' || launchAccount.accountId !== target.accountId)
    ) {
      throw launchAccountFencedError()
    }
    await checkNamed()
  }
  return { accountHome, codexHome, launchAccount, checkNamed }
}

export function wantedCodexTarget(basis: StructuredAgentLaunchBasis) {
  const { targetAccount: target, start } = basis
  if (!target || !start) {
    return target
  }
  const { accountId } = target
  return {
    accountId,
    current: () => start.current() && target.current() && target.accountId === accountId
  }
}
