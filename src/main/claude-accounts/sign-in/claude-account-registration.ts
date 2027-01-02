import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type {
  ClaudeAccountSignIn,
  ClaudeRateLimitAccountsState,
  ClaudeSignInRequest
} from '#shared/agent-accounts/managed-account-types'
import { claudeStateFileAsync, readClaudeFolderLoginAsync } from './claude-account-folder'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import { isClaudeFolderLoginForAccount } from '../selection/observed-claude-managed-login'
import { claudeGlobalConfigCandidates } from '../../claude/configuration/claude-folder-trust-file'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountStore,
  ClaudeAccountUsage
} from '../selection/claude-account-selection'
import type { ClaudeAccountFolder } from '../runtime-auth-service'
import type { ClaudeCommandConfig } from './claude-command-process'
import { findDuplicateClaudeAccount } from './claude-duplicate-account'
import { CLAUDE_SETUP_TOKEN_RENEW_MESSAGE } from '#shared/agent-accounts/claude/claude-setup-token'
import {
  commitClaudeReauthStagingFolder,
  createClaudeReauthStagingFolder,
  removeClaudeReauthStagingFolder
} from './claude-reauth-staging'
import { addClaudeSetupTokenAccount } from './claude-setup-token-registration'
import { invalidateClaudeLoginRenewalChecks } from '../runtime-auth/claude-login-renewal-due'
import {
  getClaudeSelectionTargetForAccount,
  normalizeClaudeAccountSelectionTarget,
  type ClaudeAccountSelectionTarget
} from '../selection/runtime-selection'
import { signInError } from '../../telemetry/account-sign-in-telemetry'

export const CLAUDE_SIGN_IN_NOT_FINISHED_MESSAGE =
  'Claude has not finished signing in to this account yet. Finish the sign-in in the terminal, then try again.'

type StagedClaudeReauth = {
  staging: ClaudeAccountFolder
  real: ClaudeAccountFolder
  target: ClaudeAccountSelectionTarget
}

export type ClaudeAccountRegistrationDeps = {
  store: ClaudeAccountStore
  rateLimits: ClaudeAccountUsage
  runtimeAuth: ClaudeAccountRuntime
  selection: ClaudeAccountSelection
}

/** Publish accounts only after login, so abandoned sign-ins never appear in the list. */
export class ClaudeAccountRegistration {
  private readonly stagedReauths = new Map<string, StagedClaudeReauth>()

  constructor(private readonly deps: ClaudeAccountRegistrationDeps) {}

  async begin(request: ClaudeSignInRequest): Promise<ClaudeAccountSignIn> {
    const { accountId, target, folder } = await this.prepare(request)
    return { accountId, configDir: folder.configDir, ...target }
  }

  async signIn(
    request: ClaudeSignInRequest,
    login: (folder: ClaudeCommandConfig) => Promise<void>
  ): Promise<ClaudeRateLimitAccountsState> {
    const { accountId, target, folder } = await this.prepare(request)
    const signIn = { accountId, ...target }
    try {
      const resolvedWslDistro =
        target.runtime === 'wsl'
          ? (target.wslDistro ?? parseWslUncPath(folder.readPath)?.distro ?? null)
          : null
      await login({
        windowsPath: folder.readPath,
        linuxPath: target.runtime === 'wsl' ? folder.configDir : null,
        wslDistro: resolvedWslDistro
      })
      return await this.finish(signIn, () => new HostCopyError('claudeLoginWithoutEmail'))
    } catch (error) {
      // Preserve the sign-in error if cleanup also fails.
      await this.cancel(signIn).catch((cleanupError: unknown) =>
        console.warn(
          '[claude-accounts] Could not delete an unfinished sign-in folder:',
          cleanupError
        )
      )
      throw error
    }
  }

  private async prepare(request: ClaudeSignInRequest) {
    const saved = request.accountId ? this.deps.selection.requireAccount(request.accountId) : null
    if (saved?.setupTokenAddedAt) {
      throw new Error(CLAUDE_SETUP_TOKEN_RENEW_MESSAGE)
    }
    const target = saved ? getClaudeSelectionTargetForAccount(saved) : signInTarget(request)
    const accountId = saved?.id ?? randomUUID()
    const real = await this.deps.runtimeAuth.prepareAccountFolder(accountId, target)
    if (!saved) {
      return { accountId, target, folder: real }
    }
    await this.cleanupStagedReauth(accountId).catch((error: unknown) => {
      console.warn('[claude-accounts] Could not delete previous re-auth staging folder:', error)
    })
    const staging = await createClaudeReauthStagingFolder(real, target)
    this.stagedReauths.set(accountId, { staging, real, target })
    return { accountId, target, folder: staging }
  }

  addSetupToken(label: string, token: string): Promise<ClaudeRateLimitAccountsState> {
    return addClaudeSetupTokenAccount(this.deps, label, token)
  }

  async cancel(signIn: Omit<ClaudeAccountSignIn, 'configDir'>): Promise<void> {
    invalidateClaudeLoginRenewalChecks()
    if (await this.cleanupStagedReauth(signIn.accountId)) {
      return
    }
    if (!this.deps.selection.findAccount(signIn.accountId)) {
      await this.deps.runtimeAuth.removeAccountFolder(signIn.accountId, signInTarget(signIn))
    }
  }

  async finish(
    signIn: Omit<ClaudeAccountSignIn, 'configDir'>,
    notSignedInError = () => new Error(CLAUDE_SIGN_IN_NOT_FINISHED_MESSAGE)
  ): Promise<ClaudeRateLimitAccountsState> {
    const { store, rateLimits, runtimeAuth, selection } = this.deps
    let saved = selection.findAccount(signIn.accountId)
    const target = saved ? getClaudeSelectionTargetForAccount(saved) : signInTarget(signIn)
    const staged = this.stagedReauths.get(signIn.accountId)
    // A saved account never signs in directly to its real folder; missing staging means no active login.
    if (saved && !staged) {
      throw notSignedInError()
    }
    // Merge onboarding into the state file created by a new-account login.
    const realFolder = staged
      ? staged.real
      : await runtimeAuth.prepareAccountFolder(signIn.accountId, target)
    const loginReadPath = staged ? staged.staging.readPath : realFolder.readPath
    const stateFile = await claudeStateFileAsync(loginReadPath)
    const login = await readClaudeFolderLoginAsync(stateFile)
    if (!login) {
      const { legacyFile, primaryFile } = claudeGlobalConfigCandidates({
        env: { CLAUDE_CONFIG_DIR: loginReadPath },
        homeDir: loginReadPath,
        style: process.platform === 'win32' ? 'win32' : 'posix'
      })
      const [legacyStat, primaryStat] = await Promise.all([
        stat(legacyFile).catch(() => null),
        stat(primaryFile).catch(() => null)
      ])
      console.warn('[claude-accounts] Could not resolve account email after login:', {
        runtime: target.runtime ?? 'host',
        selectedFile: basename(stateFile),
        legacySize: legacyStat?.isFile() ? legacyStat.size : null,
        primarySize: primaryStat?.isFile() ? primaryStat.size : null
      })
      throw notSignedInError()
    }
    // A start may have learned the account's user while the login was read.
    saved &&= selection.findAccount(signIn.accountId) ?? saved
    const accounts = store.getSettings().claudeManagedAccounts
    const scope = {
      managedAuthRuntime: target.runtime ?? 'host',
      wslDistro: target.runtime === 'wsl' ? (target.wslDistro ?? null) : null
    } as const
    const findDuplicate = () =>
      findDuplicateClaudeAccount(
        selection.list().accounts.filter((entry) => entry.id !== signIn.accountId),
        { email: login.email, organizationUuid: login.organizationUuid, ...scope }
      )
    if (saved) {
      if (!isClaudeFolderLoginForAccount(accounts, saved, login)) {
        const duplicate = findDuplicate()
        await this.cleanupStagedReauth(signIn.accountId).catch((cleanupError: unknown) => {
          console.warn(
            '[claude-accounts] Could not delete a refused re-auth staging folder:',
            cleanupError
          )
        })
        invalidateClaudeLoginRenewalChecks()
        if (describeLogin(login) === describeLogin(saved)) {
          throw notSignedInError()
        }
        throw Object.assign(
          new HostCopyError(duplicate ? 'claudeLoginAlreadyUsed' : 'claudeLoginMismatch', {
            login: describeLogin(login),
            account: describeLogin(saved)
          }),
          { signInOutcome: 'refused' }
        )
      }
    } else if (findDuplicate()) {
      await runtimeAuth.removeAccountFolder(signIn.accountId, target)
      throw Object.assign(new HostCopyError('claudeAccountAlreadyAdded'), {
        signInOutcome: 'refused'
      })
    }
    if (staged) {
      const realStateFile = await claudeStateFileAsync(staged.real.readPath)
      const previousLogin = await readClaudeFolderLoginAsync(realStateFile)
      const preserveExistingCredentials =
        !previousLogin ||
        (saved !== undefined && isClaudeFolderLoginForAccount(accounts, saved, previousLogin))
      try {
        await commitClaudeReauthStagingFolder(
          staged.staging,
          staged.real,
          staged.target,
          preserveExistingCredentials
        )
      } finally {
        await this.cleanupStagedReauth(signIn.accountId).catch((cleanupError: unknown) => {
          console.warn(
            '[claude-accounts] Could not delete a finished re-auth staging folder:',
            cleanupError
          )
        })
      }
      this.forgetStagedReauth(signIn.accountId)
    }
    const latestAccounts = store.getSettings().claudeManagedAccounts
    const now = Date.now()
    selection.saveSettings({
      claudeManagedAccounts: [
        ...latestAccounts.filter((entry) => entry.id !== signIn.accountId),
        {
          id: signIn.accountId,
          email: login.email,
          organizationUuid: login.organizationUuid,
          organizationName: login.organizationName,
          claudeUser: login.claudeUser,
          managedAuthPath: realFolder.readPath,
          ...scope,
          wslLinuxAuthPath: target.runtime === 'wsl' ? realFolder.configDir : null,
          authMethod: 'subscription-oauth',
          createdAt: saved?.createdAt ?? now,
          updatedAt: now,
          lastAuthenticatedAt: now
        }
      ]
    })
    rateLimits.evictInactiveClaudeCache(signIn.accountId)
    // Publish the new folder for terminals using the selected account.
    await runtimeAuth.syncForCurrentSelection(target)
    selection.refreshUsage(undefined, target)
    return selection.list()
  }

  async removeWithStagedCleanup<T>(accountId: string, remove: () => Promise<T>): Promise<T> {
    await this.cleanupStagedReauth(accountId).catch((error: unknown) => {
      console.warn('[claude-accounts] Could not delete staged re-auth folder:', error)
    })
    try {
      return await remove()
    } finally {
      if (!this.deps.selection.findAccount(accountId)) {
        this.forgetStagedReauth(accountId)
      }
    }
  }

  forgetStagedReauth(accountId: string): void {
    this.stagedReauths.delete(accountId)
  }

  private async cleanupStagedReauth(accountId: string): Promise<boolean> {
    const staged = this.stagedReauths.get(accountId)
    if (!staged) {
      return false
    }
    await removeClaudeReauthStagingFolder(staged.staging, staged.target)
    if (this.stagedReauths.get(accountId) === staged) {
      this.stagedReauths.delete(accountId)
    }
    return true
  }
}

function signInTarget(request: ClaudeAccountSelectionTarget): ClaudeAccountSelectionTarget {
  const target = normalizeClaudeAccountSelectionTarget(request)
  if (target.runtime === 'wsl' && !target.wslDistro) {
    throw signInError('Choose a WSL distro before signing in.', 'refused')
  }
  return target.runtime === 'wsl'
    ? { runtime: 'wsl', wslDistro: target.wslDistro }
    : { runtime: 'host' }
}

// Same-email rows differ only by organization, so name it when known.
function describeLogin(login: { email: string; organizationName?: string | null }): string {
  return login.organizationName ? `${login.email} (${login.organizationName})` : login.email
}
