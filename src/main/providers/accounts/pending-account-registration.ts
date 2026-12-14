import type {
  ClaudeAccountSignIn,
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState,
  CodexManagedAccount,
  CodexRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import {
  assertPendingClaudeLoginMatches,
  buildClaudeMetadataSnapshot,
  isPendingManagedAccount,
  isSamePendingClaudeExpectation,
  isSamePendingCodexExpectation,
  parseAndVerifyPendingCodexAuth,
  PendingAccountSignInError
} from '../../../shared/agent-accounts/pending-managed-account'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../claude-accounts/sign-in/claude-account-folder'
import { findDuplicateClaudeAccount } from '../../claude-accounts/sign-in/claude-duplicate-account'
import {
  getClaudeSelectionTargetForAccount,
  normalizeClaudeRuntimeSelection,
  type ClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountStore,
  ClaudeAccountUsage
} from '../../claude-accounts/selection/claude-account-selection'
import { isCodexSubscriptionAuth } from '../../codex-accounts/credentials/codex-account-identity'
import {
  readCodexAuthIdentity,
  type CodexAuthIdentity
} from '../../codex-accounts/credentials/codex-auth-identity'
import { hasStoredCodexSubscription } from '../../codex-accounts/credentials/managed-codex-auth-readiness'
import type { CodexAccountSelection } from '../../codex-accounts/account-management/codex-account-selection'
import type { CodexConfigMirror } from '../../codex-accounts/managed-homes/codex-config-mirror'
import type { CodexManagedHomeLifecycle } from '../../codex-accounts/managed-homes/codex-managed-home-lifecycle'
import type { CodexManagedHomePath } from '../../codex-accounts/managed-homes/codex-managed-home-path'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export type PendingClaudeSignInContext = { expected: ClaudeManagedAccount; attempt: number }

const CHANGED_MSG = 'This pending account changed before sign-in completed.'
const unverified = (msg: string) => new PendingAccountSignInError('unverified', msg)

export async function finishPendingClaudeRegistration(args: {
  signIn: Omit<ClaudeAccountSignIn, 'configDir'>
  saved: ClaudeManagedAccount | undefined
  pendingContext: PendingClaudeSignInContext | undefined
  deps: {
    store: ClaudeAccountStore
    rateLimits: ClaudeAccountUsage
    runtimeAuth: ClaudeAccountRuntime
    selection: ClaudeAccountSelection
  }
  activeAttempts: Map<string, number>
  blockedCleanup: Set<string>
  clearQuarantine: (accountId: string, target: ClaudeAccountSelectionTarget) => Promise<void>
}): Promise<ClaudeRateLimitAccountsState> {
  const { signIn, saved, pendingContext, deps, activeAttempts, blockedCleanup, clearQuarantine } =
    args
  const { store, rateLimits, runtimeAuth, selection } = deps
  const isStale = () =>
    pendingContext !== undefined && activeAttempts.get(signIn.accountId) !== pendingContext.attempt
  if (isStale()) {
    throw unverified('A newer sign-in attempt replaced this one.')
  }
  if (!saved || !isPendingManagedAccount(saved)) {
    throw unverified('This pending Claude account is no longer available.')
  }
  const target = getClaudeSelectionTargetForAccount(saved)
  const cleanupOnFailure = async () => {
    if (!isStale()) {
      await clearQuarantine(signIn.accountId, target).catch((e: unknown) =>
        console.warn('[claude-accounts] Could not delete an unverified pending sign-in folder:', e)
      )
    }
  }
  if (pendingContext && !isSamePendingClaudeExpectation(pendingContext.expected, saved)) {
    await cleanupOnFailure()
    throw unverified(CHANGED_MSG)
  }
  if (blockedCleanup.has(signIn.accountId)) {
    throw unverified('Previous incomplete Claude sign-in data could not be cleared. Try again.')
  }
  try {
    const folder = await runtimeAuth.prepareAccountFolder(signIn.accountId, target)
    const login = await readClaudeFolderLoginAsync(await claudeStateFileAsync(folder.readPath))
    assertPendingClaudeLoginMatches(saved, login)
    const verified = login!
    const scope = {
      managedAuthRuntime: target.runtime ?? 'host',
      wslDistro: target.runtime === 'wsl' ? (target.wslDistro ?? null) : null
    } as const
    const latestAccounts = store.getSettings().claudeManagedAccounts
    const otherSaved = latestAccounts
      .filter((e) => e.id !== signIn.accountId)
      .map(selection.savedSummary)
    if (
      findDuplicateClaudeAccount(otherSaved, {
        email: verified.email,
        organizationUuid: verified.organizationUuid,
        ...scope
      })
    ) {
      throw new PendingAccountSignInError(
        'identityMismatch',
        'This Claude login already belongs to another saved account.'
      )
    }
    const latestSaved = latestAccounts.find((e) => e.id === signIn.accountId)
    if (
      isStale() ||
      !isSamePendingClaudeExpectation(pendingContext?.expected ?? saved, latestSaved)
    ) {
      throw unverified(CHANGED_MSG)
    }
    const now = Date.now()
    selection.saveSettings({
      claudeManagedAccounts: latestAccounts.map((entry) => {
        if (entry.id !== signIn.accountId) {
          return entry
        }
        const { signedOutAt: _cleared, ...rest } = entry
        return {
          ...rest,
          email: verified.email,
          organizationUuid: verified.organizationUuid ?? entry.organizationUuid ?? null,
          organizationName: verified.organizationName ?? entry.organizationName ?? null,
          managedAuthPath: folder.readPath,
          ...scope,
          wslLinuxAuthPath: scope.managedAuthRuntime === 'wsl' ? folder.configDir : null,
          authMethod: 'subscription-oauth',
          updatedAt: now,
          lastAuthenticatedAt: now
        }
      })
    })
    blockedCleanup.delete(signIn.accountId)
    if (!isStale()) {
      activeAttempts.delete(signIn.accountId)
    }
    rateLimits.evictInactiveClaudeCache(signIn.accountId)
    const next = store.getSettings()
    return buildClaudeMetadataSnapshot(
      next.claudeManagedAccounts,
      normalizeClaudeRuntimeSelection(next),
      selection.savedSummary,
      (id) => runtimeAuth.router.accountHome(id)
    )
  } catch (error) {
    await cleanupOnFailure()
    throw error
  }
}

export async function reauthenticatePendingCodexAccount(args: {
  account: CodexManagedAccount
  login: (managedHomePath: string) => Promise<void>
  loginThroughStagingHome: (
    managedHomePath: string,
    accountId: string,
    login: (managedHomePath: string) => Promise<void>,
    validateSourceAuth?: (sourceAuthContents: string) => void
  ) => Promise<void>
  deps: {
    store: Store
    rateLimits: RateLimitService
    runtimeHome: CodexRuntimeHomeService
    selection: CodexAccountSelection
    configMirror: CodexConfigMirror
    managedHomePaths: CodexManagedHomePath
    managedHomes: CodexManagedHomeLifecycle
  }
}): Promise<CodexRateLimitAccountsState> {
  const { account, login, loginThroughStagingHome, deps } = args
  const managedHomePath = await deps.managedHomePaths.ensureForReauthentication(account)
  await deps.managedHomes.clearAuth(managedHomePath, account.id)
  await deps.configMirror.safeSyncIntoManagedHome(managedHomePath, undefined, account.id)
  let verifiedIdentity: CodexAuthIdentity | null = null
  const currentPending = () =>
    deps.store.getSettings().codexManagedAccounts.find((e) => e.id === account.id)
  await loginThroughStagingHome(managedHomePath, account.id, login, (sourceAuthContents) => {
    const identity = parseAndVerifyPendingCodexAuth(
      account,
      sourceAuthContents,
      isCodexSubscriptionAuth,
      hasStoredCodexSubscription,
      readCodexAuthIdentity
    )
    if (!isSamePendingCodexExpectation(account, currentPending())) {
      throw unverified(CHANGED_MSG)
    }
    verifiedIdentity = identity
  })
  const settings = deps.store.getSettings()
  if (!verifiedIdentity || !isSamePendingCodexExpectation(account, currentPending())) {
    await deps.managedHomes.clearAuth(managedHomePath, account.id).catch(() => {})
    throw unverified(CHANGED_MSG)
  }
  const verified = verifiedIdentity as CodexAuthIdentity
  const now = Date.now()
  deps.selection.saveSettings({
    codexManagedAccounts: settings.codexManagedAccounts.map((entry) => {
      if (entry.id !== account.id) {
        return entry
      }
      const { signedOutAt: _cleared, ...rest } = entry
      return {
        ...rest,
        email: verified.email!,
        providerAccountId: verified.providerAccountId ?? entry.providerAccountId ?? null,
        workspaceLabel: verified.workspaceLabel ?? entry.workspaceLabel ?? null,
        workspaceAccountId: verified.workspaceAccountId ?? entry.workspaceAccountId ?? null,
        updatedAt: now,
        lastAuthenticatedAt: now
      }
    })
  })
  deps.runtimeHome.clearLastWrittenAuthJson(account.id)
  deps.rateLimits.evictInactiveCodexCache(account.id)
  return deps.selection.metadataSnapshot()
}
