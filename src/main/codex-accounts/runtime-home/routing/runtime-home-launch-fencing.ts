import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import {
  codexAuthIdentityCurrent,
  codexReplayAuthEpochForHome
} from '../../../codex/structured/launch/codex-auth-epoch'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import type {
  CodexHomeLaunchOptions,
  CodexSelfContainedManagedHomeResolution
} from '../runtime-home-service-types'
import {
  sameLaunchHomePath,
  sameManagedHostAccount,
  type ResolvedHostLaunchHome
} from './self-contained-managed-home-resolution'

export type VerifiedStableHostLaunchHome = ResolvedHostLaunchHome & {
  authHome: string
  authEpochBefore: number
}

export async function assertStableHostLaunchHome(deps: {
  assertHome: NonNullable<CodexHomeLaunchOptions['assertHome']>
  resolveReadOnly: () => Promise<ResolvedHostLaunchHome>
}): Promise<VerifiedStableHostLaunchHome> {
  const before = await deps.resolveReadOnly()
  const authHome = before.homePath ?? getSystemCodexHomePath()
  const authEpochBefore = codexReplayAuthEpochForHome(authHome)
  if (!codexAuthIdentityCurrent(authHome, authEpochBefore)) {
    throw launchAccountFencedError()
  }
  await deps.assertHome(before.homePath)
  const after = await deps.resolveReadOnly()
  if (
    !sameManagedHostAccount(
      before.selfContained?.account ?? null,
      after.selfContained?.account ?? null
    ) ||
    (before.selfContained?.resolved.kind ?? null) !==
      (after.selfContained?.resolved.kind ?? null) ||
    !sameLaunchHomePath(before.homePath, after.homePath) ||
    !codexAuthIdentityCurrent(authHome, authEpochBefore)
  ) {
    throw launchAccountFencedError()
  }
  return { ...after, authHome, authEpochBefore }
}

type HostManagedLaunchDeps = {
  options?: CodexHomeLaunchOptions
  sharedBefore: boolean
  initialStableHome: VerifiedStableHostLaunchHome | null
  getSelfContainedAccount: () => CodexManagedAccount | null
  isHistoryShared: () => boolean
  isPreparedForLaunch: (homePath: string, shared: boolean) => boolean
  ensureHistoryPrepared?: (homePath: string) => Promise<void>
  resolveSelfContainedHomeAsync: (
    account: CodexManagedAccount
  ) => Promise<CodexSelfContainedManagedHomeResolution>
  prepareManagedHome: (
    account: CodexManagedAccount,
    unavailableManagedHomePath: string | undefined,
    deferConfigSync: CodexHomeLaunchOptions['deferConfigSync'],
    assertHome: CodexHomeLaunchOptions['assertHome'],
    preResolved: CodexSelfContainedManagedHomeResolution
  ) => Promise<string | null>
}

export function prepareHostManagedAccountLaunch(
  deps: HostManagedLaunchDeps
): Promise<string | null> {
  const { options } = deps
  const deferConfigSync = options?.reusePreparedLaunch ? () => {} : options?.deferConfigSync
  return options?.assertHome
    ? prepareVerifiedLaunch(deps, options, options.assertHome, deferConfigSync)
    : prepareSettledLaunch(deps, deferConfigSync)
}

/** The caller verified one home: any change since then fails the launch. */
async function prepareVerifiedLaunch(
  deps: HostManagedLaunchDeps,
  options: CodexHomeLaunchOptions,
  assertHome: NonNullable<CodexHomeLaunchOptions['assertHome']>,
  deferConfigSync: CodexHomeLaunchOptions['deferConfigSync']
): Promise<string | null> {
  const stable = deps.initialStableHome
  const account = deps.getSelfContainedAccount()
  if (
    !stable ||
    !sameManagedHostAccount(account, stable.selfContained?.account ?? null) ||
    !codexAuthIdentityCurrent(stable.authHome, stable.authEpochBefore)
  ) {
    throw launchAccountFencedError()
  }
  if (!account) {
    return null
  }
  if (
    options.reusePreparedLaunch &&
    !deps.isPreparedForLaunch(account.managedHomePath, deps.sharedBefore)
  ) {
    throw launchAccountFencedError()
  }
  const preResolved = stable.selfContained!.resolved
  const assertUnchanged = (): void => {
    if (
      !sameManagedHostAccount(deps.getSelfContainedAccount(), account) ||
      (options.reusePreparedLaunch && deps.isHistoryShared() !== deps.sharedBefore) ||
      !codexAuthIdentityCurrent(stable.authHome, stable.authEpochBefore)
    ) {
      throw launchAccountFencedError()
    }
  }
  return deps.prepareManagedHome(
    account,
    options.unavailableManagedHomePath,
    deferConfigSync,
    // Owned homes already passed assertHome + post-await ownership checks in assertStableHostLaunchHome.
    preResolved.kind === 'owned'
      ? undefined
      : async (home) => {
          await assertHome(home)
          assertUnchanged()
          const rechecked = await deps.resolveSelfContainedHomeAsync(account)
          if (rechecked.kind === 'indeterminate') {
            throw new ManagedCodexHomeTemporarilyUnavailableError()
          }
          if (rechecked.kind !== preResolved.kind) {
            throw launchAccountFencedError()
          }
          assertUnchanged()
        },
    preResolved
  )
}

/** Nothing was verified: starts over while the selection changes or the home's history isn't ready. */
async function prepareSettledLaunch(
  deps: HostManagedLaunchDeps,
  deferConfigSync: CodexHomeLaunchOptions['deferConfigSync']
): Promise<string | null> {
  const { options } = deps
  const ensuredHistory = new Set<string>()
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const account = deps.getSelfContainedAccount()
    if (!account) {
      return null
    }
    const currentShared = deps.isHistoryShared()
    if (
      options?.reusePreparedLaunch &&
      !deps.isPreparedForLaunch(account.managedHomePath, currentShared)
    ) {
      throw launchAccountFencedError()
    }
    const resolved = await deps.resolveSelfContainedHomeAsync(account)
    if (!sameManagedHostAccount(deps.getSelfContainedAccount(), account)) {
      if (options?.reusePreparedLaunch) {
        throw launchAccountFencedError()
      }
      continue
    }
    if (
      options?.reusePreparedLaunch &&
      (deps.isHistoryShared() !== currentShared ||
        !deps.isPreparedForLaunch(account.managedHomePath, currentShared))
    ) {
      throw launchAccountFencedError()
    }
    if (
      deps.ensureHistoryPrepared &&
      resolved.kind === 'owned' &&
      !deps.isPreparedForLaunch(resolved.homePath, currentShared)
    ) {
      const historyKey = `${resolved.homePath}\0${currentShared}`
      if (!ensuredHistory.has(historyKey)) {
        ensuredHistory.add(historyKey)
        await deps.ensureHistoryPrepared(resolved.homePath)
        continue
      }
    }
    return deps.prepareManagedHome(
      account,
      options?.unavailableManagedHomePath,
      deferConfigSync,
      undefined,
      resolved
    )
  }
  throw new ManagedCodexHomeTemporarilyUnavailableError()
}

export async function prepareHostAccountHistoryForLaunch(deps: {
  assertHome?: CodexHomeLaunchOptions['assertHome']
  getSelfContainedAccount: () => CodexManagedAccount | null
  resolveSelfContainedHomeAsync: (
    account: CodexManagedAccount
  ) => Promise<CodexSelfContainedManagedHomeResolution>
  isHistoryShared: () => boolean
  prepareAccountHistory: (accountHome: string) => Promise<void>
}): Promise<void> {
  // Codex must start on linked history, so the launched home's pass finishes first; the
  // selection or the setting may change while it runs, so prepare until both held still.
  let prepared: string | null = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const account = deps.getSelfContainedAccount()
    const resolved = account ? await deps.resolveSelfContainedHomeAsync(account) : null
    if (account && !sameManagedHostAccount(deps.getSelfContainedAccount(), account)) {
      if (deps.assertHome) {
        throw launchAccountFencedError()
      }
      continue
    }
    if (deps.assertHome && resolved?.kind === 'indeterminate') {
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    const accountHome = resolved?.kind === 'owned' ? resolved.homePath : null
    const shared = deps.isHistoryShared()
    if (!accountHome || `${accountHome}\0${shared}` === prepared) {
      break
    }
    if (deps.assertHome) {
      const authEpochBefore = codexReplayAuthEpochForHome(accountHome)
      if (!codexAuthIdentityCurrent(accountHome, authEpochBefore)) {
        throw launchAccountFencedError()
      }
      await deps.assertHome(accountHome)
      const currentAccount = deps.getSelfContainedAccount()
      if (!sameManagedHostAccount(currentAccount, account) || deps.isHistoryShared() !== shared) {
        throw launchAccountFencedError()
      }
      const rechecked = await deps.resolveSelfContainedHomeAsync(currentAccount!)
      if (rechecked.kind === 'indeterminate') {
        throw new ManagedCodexHomeTemporarilyUnavailableError()
      }
      if (
        rechecked.kind !== 'owned' ||
        !sameLaunchHomePath(rechecked.homePath, accountHome) ||
        !sameManagedHostAccount(deps.getSelfContainedAccount(), account) ||
        deps.isHistoryShared() !== shared ||
        !codexAuthIdentityCurrent(accountHome, authEpochBefore)
      ) {
        throw launchAccountFencedError()
      }
    }
    await deps.prepareAccountHistory(accountHome)
    prepared = `${accountHome}\0${shared}`
  }
}
