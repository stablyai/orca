import { bindCodexUser, savedCodexUser } from '../../credentials/saved-codex-user'
import type { Store } from '../../../persistence/loading-store/store'
import type { StructuredAgentLaunchBasis } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { mergeSessionEnvironment } from '../../../runtime/agent-session/environment/structured-session-child-env'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { CodexPreparedLaunchAccount } from '../../../codex/structured/launch/codex-structured-launch-account'
import {
  codexEnvironmentOverridesLogin,
  codexUsesHostCredentials,
  readCodexHomeFile
} from '../../../codex/structured/launch/codex-configured-launch-defaults'
import { lstat, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  codexHomeOverrideOffMain,
  guardCodexHomeWrites,
  mirrorCodexResourcesOffMain
} from '../../../codex/trust/project-trust/codex-project-trust-worker-client'
import type { NamedCodexHomeGuard } from '../../../codex/trust/project-trust/codex-project-trust-worker-protocol'
import { join } from 'node:path'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { validAccountId } from '../../../runtime/agent-session/records/agent-session-account-move'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import {
  codexAuthIdentityCurrent,
  codexReplayAuthEpochForHome
} from '../../../codex/structured/launch/codex-auth-epoch'
import { readCodexAuthIdentity } from '../../credentials/codex-auth-identity'
import {
  hasStoredCodexSubscription,
  waitForNamedCodexAuth,
  readMatchedNamedCodexLogin
} from '../../credentials/managed-codex-auth-readiness'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import { sameLaunchHomePath } from './self-contained-managed-home-resolution'
import type {
  CodexHomeLaunchOptions,
  CodexSelfContainedManagedHomeResolution
} from '../runtime-home-service-types'

export type NamedLaunchOptions = CodexHomeLaunchOptions & {
  onVerified?: (check: (path: string | null) => Promise<void>, guard?: NamedCodexHomeGuard) => void
}

function requireLaunch(condition: unknown): asserts condition {
  if (!condition) {
    throw launchAccountFencedError()
  }
}

/** The folder a session named to this saved account launches in; throws when it can't start there. */
export async function codexSavedAccountHome(
  codexManagedAccounts: GlobalSettings['codexManagedAccounts'],
  id: string
): Promise<string> {
  const account = namedAccount({ codexManagedAccounts }, id)
  requireLaunch(account)
  let login: string | null = null
  const read = async () =>
    (login = await readCodexHomeFile(account.managedHomePath, 'auth.json').catch(() => null))
  requireLaunch(await waitForNamedCodexAuth(read, () => true))
  requireLaunch(login && readMatchedNamedCodexLogin(login, account))
  return account.managedHomePath
}

function namedAccount(
  settings: Pick<GlobalSettings, 'codexManagedAccounts'>,
  id: string | null
): CodexManagedAccount | null {
  const roster = settings.codexManagedAccounts
  const system = getSystemCodexHomePath()
  if (id === null) {
    requireLaunch(!roster.some((row) => sameLaunchHomePath(row.managedHomePath, system)))
    return null
  }
  const matches = roster.filter((row) => row.id === id)
  const account = matches[0]
  requireLaunch(
    matches.length === 1 &&
      account &&
      account.signedOutAt === undefined &&
      (account.managedHomeRuntime === undefined || account.managedHomeRuntime === 'host') &&
      !account.wslDistro &&
      !account.wslLinuxHomePath &&
      account.managedHomePath &&
      !sameLaunchHomePath(account.managedHomePath, system) &&
      !roster.some(
        (row) => row !== account && sameLaunchHomePath(row.managedHomePath, account.managedHomePath)
      )
  )
  return account
}

export async function prepareNamedCodexLaunchHome(
  target: TargetAccount,
  launchEnv: NodeJS.ProcessEnv | undefined,
  options: NamedLaunchOptions,
  deps: {
    store: Pick<Store, 'getSettings' | 'updateSettings'>
    resolve: (account: CodexManagedAccount) => Promise<CodexSelfContainedManagedHomeResolution>
    managedAccountsRoot: string
    prepared: (home: string, shared: boolean) => boolean
    prepareHistory: (home: string, shared: boolean, check: () => Promise<void>) => Promise<void>
  }
): Promise<string | null> {
  const { accountId } = target
  requireLaunch(target.current() && validAccountId(accountId))
  const settings = deps.store.getSettings()
  const shared = isCodexHistorySharedAcrossAccounts(settings)
  const selected = namedAccount(settings, accountId)
  const account = selected ? { ...selected, chatgptUser: savedCodexUser(selected) } : null
  const system = getSystemCodexHomePath()
  const home = account?.managedHomePath ?? system
  const result = account ? home : null
  requireLaunch(!parseWslUncPath(home))
  const epoch = codexReplayAuthEpochForHome(home)
  const auth = join(home, 'auth.json')
  const check = () => {
    const current = deps.store.getSettings()
    requireLaunch(
      target.current() &&
        target.accountId === accountId &&
        codexAuthIdentityCurrent(home, epoch) &&
        getSystemCodexHomePath() === system &&
        isCodexHistorySharedAcrossAccounts(current) === shared
    )
    const row = namedAccount(current, accountId)
    requireLaunch(
      row?.managedHomePath === account?.managedHomePath &&
        row?.email === account?.email &&
        row?.providerAccountId === account?.providerAccountId &&
        row?.workspaceAccountId === account?.workspaceAccountId &&
        row?.lastAuthenticatedAt === account?.lastAuthenticatedAt
    )
    if (row && account) {
      const user = savedCodexUser(row)
      requireLaunch(!account.chatgptUser || account.chatgptUser.id === user?.id)
      account.chatgptUser = user
    }
  }
  const guard = account
    ? guardCodexHomeWrites(
        { account, systemHome: system, managedAccountsRoot: deps.managedAccountsRoot },
        check
      )
    : undefined
  const verifyOwnership = async () => {
    check()
    if (account) {
      const resolved = await deps.resolve(account)
      requireLaunch(resolved.kind === 'owned' && resolved.homePath === home)
    } else {
      requireLaunch(!(await codexHomeOverrideOffMain(launchEnv)))
      requireLaunch((await lstat(system).catch(() => null))?.isDirectory())
    }
    check()
  }
  const readLogin = async () => {
    try {
      const file = await (account ? lstat : stat)(auth)
      if (!file.isFile()) {
        throw launchAccountFencedError()
      }
      return await readCodexHomeFile(home, 'auth.json')
    } catch (error) {
      if (
        isDefinitiveAbsence(error) ||
        (error instanceof Error &&
          'code' in error &&
          (error.code === 'EPERM' || error.code === 'EBUSY'))
      ) {
        return null
      }
      throw error
    }
  }
  await verifyOwnership()
  if (account) {
    requireLaunch(await waitForNamedCodexAuth(readLogin, target.current))
  }
  const systemLogin = async () => {
    const contents = await readLogin()
    return contents && hasStoredCodexSubscription(contents) ? readCodexAuthIdentity(contents) : null
  }
  const initialSystemLogin = account ? null : await systemLogin()
  const recheck = async (path: string | null = result) => {
    requireLaunch(path === result)
    check()
    requireLaunch(await codexUsesHostCredentials(home, launchEnv ?? {}))
    await verifyOwnership()
    if (account) {
      const contents = await readLogin()
      check()
      const login = contents && readMatchedNamedCodexLogin(contents, account)
      requireLaunch(login)
      const chatgptUser = !account.chatgptUser && bindCodexUser(account, login.chatgptUserId)
      if (chatgptUser) {
        account.chatgptUser = chatgptUser
        deps.store.updateSettings({
          codexManagedAccounts: deps.store
            .getSettings()
            .codexManagedAccounts.map((row) =>
              row.id === accountId ? { ...row, chatgptUser } : row
            )
        })
      }
      requireLaunch(!options.reusePreparedLaunch || deps.prepared(home, shared))
    } else {
      const login = await systemLogin()
      requireLaunch(
        login?.providerAccountId === initialSystemLogin?.providerAccountId &&
          login?.workspaceAccountId === initialSystemLogin?.workspaceAccountId &&
          login?.email === initialSystemLogin?.email
      )
    }
    check()
  }
  const verify = async () => {
    await options.assertHome?.(result)
    await recheck()
    check()
  }
  await verify()
  if (options.reusePreparedLaunch) {
    requireLaunch(options.assertHome)
  } else if (guard) {
    requireLaunch(options.deferConfigSync)
    check()
    await deps.prepareHistory(home, shared, recheck)
    await verify()
    check()
    await mirrorCodexResourcesOffMain(guard)
    await recheck()
    options.deferConfigSync({ runtimeHomePath: home, systemHomePath: system })
  }
  options.onVerified?.(recheck, guard)
  return result
}

export type NamedPreparation = NonNullable<ReturnType<typeof namedPreparation>>

export function namedPreparation(record: AgentSessionRecord, targetAccount?: TargetAccount) {
  if (!targetAccount) {
    return
  }
  if (
    record.provider !== 'codex' ||
    record.location.wslDistro !== null ||
    !targetAccount.current()
  ) {
    throw launchAccountFencedError()
  }
  const id = targetAccount.accountId
  let check: ((path: string | null) => Promise<void>) | undefined
  let verified: string | null | undefined
  const checkNamed = async () => {
    requireLaunch(
      verified !== undefined && check && targetAccount.current() && targetAccount.accountId === id
    )
    await check(verified)
    requireLaunch(targetAccount.current() && targetAccount.accountId === id)
  }
  return {
    targetAccount,
    onVerified: (current: (path: string | null) => Promise<void>) => {
      check = current
    },
    async verify(path: string | null) {
      verified = path
      await checkNamed()
      requireLaunch(id === null ? path === null : !!path)
    },
    async prepared(home: AgentSessionAccountHome | null): Promise<CodexPreparedLaunchAccount> {
      await checkNamed()
      requireLaunch(
        home &&
          requireLegacyAgentSessionAccountHome(home).path === (verified ?? getSystemCodexHomePath())
      )
      return id === null
        ? { home, route: 'system', checkNamed }
        : { home, route: 'managed', accountId: id, checkNamed }
    }
  }
}

export async function checkNamedEnvironment(
  basis: StructuredAgentLaunchBasis,
  environment: Record<string, string>
): Promise<void> {
  const session = await basis.sessionEnv?.(basis.record)
  const { env } = mergeSessionEnvironment(session ?? null, environment, [])
  if (codexEnvironmentOverridesLogin(resolveProviderChildEnv({ env }, process.env))) {
    throw launchAccountFencedError()
  }
}
