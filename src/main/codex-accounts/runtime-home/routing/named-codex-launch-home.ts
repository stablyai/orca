import { codexUsesHostCredentials } from '../../../codex/structured/launch/codex-configured-launch-defaults'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { CodexPreparedLaunchAccount } from '../../../codex/structured/launch/codex-structured-launch-account'
import { lstatSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { validAccountId } from '../../../runtime/agent-session/records/agent-session-account-move'
import {
  getSystemCodexHomePath,
  syncSystemCodexResourcesIntoManagedHome
} from '../../../codex/configuration/homes/codex-home-paths'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import {
  codexAuthIdentityCurrent,
  codexReplayAuthEpochForHome
} from '../../../codex/structured/launch/codex-auth-epoch'
import {
  codexAuthMatchesManagedAccount,
  readCodexAuthIdentity
} from '../../credentials/codex-auth-identity'
import {
  hasStoredCodexSubscription,
  waitForManagedCodexAuthReady
} from '../../credentials/managed-codex-auth-readiness'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import { sameLaunchHomePath } from './self-contained-managed-home-resolution'
import type {
  CodexHomeLaunchOptions,
  CodexSelfContainedManagedHomeResolution
} from '../runtime-home-service-types'

export type NamedLaunchOptions = CodexHomeLaunchOptions & {
  onVerified?: (check: (path: string | null) => void) => void
}

function requireLaunch(condition: unknown): asserts condition {
  if (!condition) {
    throw launchAccountFencedError()
  }
}

function namedAccount(settings: GlobalSettings, id: string | null): CodexManagedAccount | null {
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
    settings: () => GlobalSettings
    resolve: (account: CodexManagedAccount) => Promise<CodexSelfContainedManagedHomeResolution>
    stillOwned: (account: CodexManagedAccount) => boolean
    prepared: (home: string, shared: boolean) => boolean
    prepareHistory: (home: string) => Promise<void>
  }
): Promise<string | null> {
  const { accountId } = target
  requireLaunch(target.current() && validAccountId(accountId))
  const settings = deps.settings()
  const shared = isCodexHistorySharedAcrossAccounts(settings)
  const selected = namedAccount(settings, accountId)
  const account = selected ? { ...selected } : null
  const system = getSystemCodexHomePath()
  const home = account?.managedHomePath ?? system
  const result = account ? home : null
  requireLaunch(!parseWslUncPath(home))
  const epoch = codexReplayAuthEpochForHome(home)
  const auth = join(home, 'auth.json')
  const check = () => {
    const current = deps.settings()
    requireLaunch(
      target.current() &&
        target.accountId === accountId &&
        codexAuthIdentityCurrent(home, epoch) &&
        getSystemCodexHomePath() === system &&
        (account || !hasCustomCodexHomeOverrideForLaunch(launchEnv)) &&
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
  }
  const verifyOwnership = async () => {
    check()
    if (account) {
      const resolved = await deps.resolve(account)
      requireLaunch(resolved.kind === 'owned' && resolved.homePath === home)
      check()
    } else {
      requireLaunch(lstatSync(system, { throwIfNoEntry: false })?.isDirectory())
    }
  }
  await verifyOwnership()
  if (account) {
    const initial = lstatSync(auth, { throwIfNoEntry: false })
    requireLaunch(!initial || initial.isFile())
    const ready = waitForManagedCodexAuthReady({
      codexHomePath: home,
      settings,
      target: { runtime: 'host' },
      current: () => target.current()
    })
    if (ready) {
      requireLaunch(await ready)
      await verifyOwnership()
    }
  }
  requireLaunch(codexUsesHostCredentials(home, launchEnv ?? {}))
  const readLogin = () => {
    try {
      const file = (account ? lstatSync : statSync)(auth, { throwIfNoEntry: false })
      if (file?.isFile()) {
        const contents = readFileSync(auth, 'utf8')
        if (hasStoredCodexSubscription(contents)) {
          return contents
        }
      }
    } catch {
      // A missing file cannot prove a saved subscription.
    }
    return null
  }
  const systemLogin = () => {
    const contents = readLogin()
    return contents ? readCodexAuthIdentity(contents) : null
  }
  const initialSystemLogin = account ? null : systemLogin()
  const assertCurrent = (path: string | null = result) => {
    requireLaunch(path === result)
    check()
    if (account) {
      const contents = readLogin()
      requireLaunch(contents && codexAuthMatchesManagedAccount(contents, account, null))
      requireLaunch(
        account.email.trim() && readCodexAuthIdentity(contents)?.email === account.email.trim()
      )
    } else {
      const login = systemLogin()
      requireLaunch(
        login?.providerAccountId === initialSystemLogin?.providerAccountId &&
          login?.workspaceAccountId === initialSystemLogin?.workspaceAccountId &&
          login?.email === initialSystemLogin?.email
      )
    }
  }
  const verify = async () => {
    await options.assertHome?.(result)
    await verifyOwnership()
    assertCurrent()
  }
  await verify()
  if (options.reusePreparedLaunch) {
    requireLaunch(options.assertHome && (!account || deps.prepared(home, shared)))
  } else if (account) {
    requireLaunch(options.deferConfigSync)
    await deps.prepareHistory(home)
    await verify()
    syncSystemCodexResourcesIntoManagedHome(home)
    options.deferConfigSync({ runtimeHomePath: home, systemHomePath: system })
  }
  const recheck = (path: string | null) => {
    assertCurrent(path)
    if (account) {
      requireLaunch(
        deps.stillOwned(account) && (!options.reusePreparedLaunch || deps.prepared(home, shared))
      )
    } else {
      requireLaunch(lstatSync(system, { throwIfNoEntry: false })?.isDirectory())
    }
  }
  options.onVerified?.(recheck)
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
  let check: ((path: string | null) => void) | undefined
  let verified: string | null | undefined
  const checkNamed = () => {
    requireLaunch(
      verified !== undefined && check && targetAccount.current() && targetAccount.accountId === id
    )
    check(verified)
  }
  return {
    targetAccount,
    onVerified: (current: (path: string | null) => void) => {
      check = current
    },
    verify(path: string | null) {
      verified = path
      checkNamed()
      requireLaunch(id === null ? path === null : !!path)
    },
    prepared(home: AgentSessionAccountHome | null): CodexPreparedLaunchAccount {
      checkNamed()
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
