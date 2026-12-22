import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { assertCodexLaunchSource } from '../../../codex/configuration/settings/config-settings-baseline'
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

export async function prepareHostManagedAccountLaunch(deps: {
  options?: CodexHomeLaunchOptions
  sharedBefore: boolean
  initialStableHome: VerifiedStableHostLaunchHome | null
  getSelfContainedAccount: () => CodexManagedAccount | null
  isHistoryShared: () => boolean
  captureReadiness: (home: string, shared: boolean) => () => Promise<boolean>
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
}): Promise<string | null> {
  const { options } = deps
  const deferConfigSync: CodexHomeLaunchOptions['deferConfigSync'] = options?.reusePreparedLaunch
    ? async (homes, syncResources) => {
        await assertCodexLaunchSource(homes)
        syncResources?.()
      }
    : options?.deferConfigSync
  const prepare = async (
    account: CodexManagedAccount,
    shared: boolean,
    resolved: CodexSelfContainedManagedHomeResolution,
    ready: () => Promise<boolean>,
    assertHome?: CodexHomeLaunchOptions['assertHome']
  ) => {
    const home = await deps.prepareManagedHome(
      account,
      options?.unavailableManagedHomePath,
      deferConfigSync,
      assertHome,
      resolved
    )
    if (home && resolved.kind === 'owned') {
      const check = async () => {
        if (
          !(await ready()) ||
          deps.isHistoryShared() !== shared ||
          !sameManagedHostAccount(deps.getSelfContainedAccount(), account) ||
          (deps.initialStableHome &&
            !codexAuthIdentityCurrent(
              deps.initialStableHome.authHome,
              deps.initialStableHome.authEpochBefore
            ))
        ) {
          throw launchAccountFencedError()
        }
      }
      options?.onHistoryPrepared?.(check)
      await check()
    }
    return home
  }
  if (options?.assertHome) {
    const account = deps.getSelfContainedAccount()
    const expectedAccount = deps.initialStableHome?.selfContained?.account ?? null
    if (
      !deps.initialStableHome ||
      !sameManagedHostAccount(account, expectedAccount) ||
      !codexAuthIdentityCurrent(
        deps.initialStableHome.authHome,
        deps.initialStableHome.authEpochBefore
      )
    ) {
      throw launchAccountFencedError()
    }
    if (!account) {
      return null
    }
    const { authHome, authEpochBefore } = deps.initialStableHome
    const preResolved = deps.initialStableHome.selfContained!.resolved
    const assertCurrent = () => {
      if (
        !sameManagedHostAccount(deps.getSelfContainedAccount(), account) ||
        deps.isHistoryShared() !== deps.sharedBefore ||
        !codexAuthIdentityCurrent(authHome, authEpochBefore)
      ) {
        throw launchAccountFencedError()
      }
    }
    const ready = deps.captureReadiness(account.managedHomePath, deps.sharedBefore)
    if ((options.reusePreparedLaunch || preResolved.kind === 'owned') && !(await ready())) {
      throw launchAccountFencedError()
    }
    assertCurrent()
    return prepare(
      account,
      deps.sharedBefore,
      preResolved,
      ready,
      // Owned homes already passed assertHome + post-await ownership checks in assertStableHostLaunchHome.
      preResolved.kind === 'owned'
        ? undefined
        : async (home) => {
            await options.assertHome!(home)
            assertCurrent()
            const rechecked = await deps.resolveSelfContainedHomeAsync(account)
            if (rechecked.kind === 'indeterminate') {
              throw new ManagedCodexHomeTemporarilyUnavailableError()
            }
            assertCurrent()
            if (rechecked.kind !== preResolved.kind) {
              throw launchAccountFencedError()
            }
          }
    )
  }
  const ensuredHistory = new Set<string>()
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const account = deps.getSelfContainedAccount()
    if (!account) {
      return null
    }
    const currentShared = deps.isHistoryShared()
    const ready = deps.captureReadiness(account.managedHomePath, currentShared)
    if (options?.reusePreparedLaunch && !(await ready())) {
      throw launchAccountFencedError()
    }
    const resolved = await deps.resolveSelfContainedHomeAsync(account)
    if (!sameManagedHostAccount(deps.getSelfContainedAccount(), account)) {
      if (options?.reusePreparedLaunch) {
        throw launchAccountFencedError()
      }
      continue
    }
    if (resolved.kind === 'owned' && !(await ready())) {
      if (options?.reusePreparedLaunch || !deps.ensureHistoryPrepared) {
        throw launchAccountFencedError()
      }
      const historyKey = `${resolved.homePath}\0${currentShared}`
      if (ensuredHistory.has(historyKey)) {
        throw new ManagedCodexHomeTemporarilyUnavailableError(
          'Codex history must settle at the selected store before launching.'
        )
      }
      ensuredHistory.add(historyKey)
      await deps.ensureHistoryPrepared(resolved.homePath)
      continue
    }
    if (
      !sameManagedHostAccount(deps.getSelfContainedAccount(), account) ||
      deps.isHistoryShared() !== currentShared
    ) {
      if (options?.reusePreparedLaunch) {
        throw launchAccountFencedError()
      }
      continue
    }
    return prepare(account, currentShared, resolved, ready)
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
