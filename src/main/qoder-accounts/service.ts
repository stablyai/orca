import { randomUUID } from 'node:crypto'
import type {
  QoderManagedAccount,
  QoderRateLimitAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  normalizeManagedAccountDisplayName,
  withManagedAccountDisplayName
} from '../../shared/agent-accounts/managed-account-display-names'
import type { Store } from '../persistence/loading-store/store'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { QoderRateLimitTarget } from '../rate-limits/service/service-qoder-usage-fetch'
import { readQoderAuthStatus } from '../rate-limits/providers/qoder/qoder-auth-status'
import { runQoderLoginSession } from './qoder-login-session'
import { QoderManagedConfigPath } from './qoder-managed-config-path'
import {
  buildQoderAccountsState,
  qoderIdentityLabel,
  resolveInactiveQoderAccounts,
  resolveQoderRateLimitTarget,
  type InactiveQoderAccountInfo
} from './qoder-account-state'

export type { InactiveQoderAccountInfo }

let activeQoderAccountService: QoderAccountService | null = null

export function setActiveQoderAccountService(service: QoderAccountService | null): void {
  activeQoderAccountService = service
}

export function getActiveQoderManagedConfigDir(): string | null {
  return activeQoderAccountService?.resolveActiveConfigDir() ?? null
}

export class QoderAccountService {
  private mutationQueue: Promise<unknown> = Promise.resolve()
  private cancelPendingQoderLogin: (() => boolean) | null = null
  private pendingLoginUrl: string | null = null
  private readonly pendingLoginUrlListeners = new Set<(url: string | null) => void>()
  private readonly selectionListeners = new Set<(accountId: string | null) => void>()
  private readonly configPaths: QoderManagedConfigPath

  constructor(
    private readonly store: Store,
    private readonly rateLimits: RateLimitService,
    options: { rootDir?: string } = {}
  ) {
    this.configPaths = new QoderManagedConfigPath(options.rootDir)
  }

  private serializeMutation<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn)
    this.mutationQueue = next.catch(() => {})
    return next
  }

  cancelPendingLogin(): boolean {
    return this.cancelPendingQoderLogin?.() ?? false
  }

  getPendingLoginUrl(): string | null {
    return this.pendingLoginUrl
  }

  onPendingLoginUrlChanged(listener: (url: string | null) => void): void {
    this.pendingLoginUrlListeners.add(listener)
  }

  onSelectionApplied(listener: (accountId: string | null) => void): () => void {
    this.selectionListeners.add(listener)
    return () => {
      this.selectionListeners.delete(listener)
    }
  }

  private setPendingLoginUrl(url: string | null): void {
    if (this.pendingLoginUrl === url) {
      return
    }
    this.pendingLoginUrl = url
    for (const listener of this.pendingLoginUrlListeners) {
      listener(url)
    }
  }

  private notifySelectionApplied(accountId: string | null): void {
    for (const listener of this.selectionListeners) {
      try {
        listener(accountId)
      } catch {
        // One listener failure must not interrupt others.
      }
    }
  }

  resolveActiveConfigDir(): string | null {
    const settings = this.store.getSettings()
    const activeId = settings.activeQoderManagedAccountId
    if (!activeId) {
      return null
    }
    const account = settings.qoderManagedAccounts.find((entry) => entry.id === activeId)
    if (!account) {
      return null
    }
    try {
      return this.configPaths.assertOwned(account.managedConfigDir, account.id)
    } catch {
      return null
    }
  }

  resolveRateLimitTarget(): QoderRateLimitTarget {
    return resolveQoderRateLimitTarget(this.store.getSettings(), this.configPaths)
  }

  resolveInactiveAccounts(): InactiveQoderAccountInfo[] {
    return resolveInactiveQoderAccounts(this.store.getSettings(), this.configPaths)
  }

  async listAccounts(): Promise<QoderRateLimitAccountsState> {
    const status = await readQoderAuthStatus()
    return buildQoderAccountsState(this.store.getSettings(), status.identity)
  }

  async addAccount(): Promise<QoderRateLimitAccountsState> {
    this.cancelPendingLogin()
    return this.serializeMutation(async () => {
      const newId = randomUUID()
      const managedConfigDir = this.configPaths.createForAccount(newId)
      try {
        await this.runLogin(managedConfigDir)
        const auth = await readQoderAuthStatus({ configDir: managedConfigDir })
        if (!auth.identity.loggedIn) {
          throw new Error('Qoder sign-in finished, but no authenticated Qoder session was found.')
        }
        const now = Date.now()
        const settings = this.store.getSettings()
        const email = qoderIdentityLabel(auth.identity)
        const existing = settings.qoderManagedAccounts.find(
          (entry) =>
            entry.email.toLowerCase() === email.toLowerCase() &&
            (entry.orgId ?? null) === (auth.identity.orgId ?? null)
        )
        const account: QoderManagedAccount = {
          id: newId,
          email,
          username: auth.identity.username,
          userType: auth.identity.userType,
          orgId: auth.identity.orgId,
          managedConfigDir,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          lastAuthenticatedAt: now
        }
        const nextAccounts = existing
          ? settings.qoderManagedAccounts.map((entry) =>
              entry.id === existing.id ? account : entry
            )
          : [...settings.qoderManagedAccounts, account]
        if (existing) {
          try {
            this.configPaths.safeRemove(existing.managedConfigDir, existing.id)
          } catch {
            // Best-effort cleanup of replaced account folder.
          }
        }
        this.store.updateSettings({
          qoderManagedAccounts: nextAccounts,
          activeQoderManagedAccountId: newId
        })
        this.notifySelectionApplied(newId)
        this.rateLimits.invalidateQoderState()
        void this.rateLimits.refreshQoderOnly()
        return await this.listAccounts()
      } catch (error) {
        try {
          this.configPaths.safeRemove(managedConfigDir, newId)
        } catch {
          // Best-effort cleanup of abandoned temp dir.
        }
        throw error
      }
    })
  }

  async reauthenticateAccount(accountId: string): Promise<QoderRateLimitAccountsState> {
    this.cancelPendingLogin()
    return this.serializeMutation(async () => {
      const existing = this.store
        .getSettings()
        .qoderManagedAccounts.find((entry) => entry.id === accountId)
      if (!existing) {
        throw new Error('Qoder managed account not found.')
      }
      const configDir = this.configPaths.assertOwned(existing.managedConfigDir, existing.id)
      await this.runLogin(configDir)
      const auth = await readQoderAuthStatus({ configDir })
      if (!auth.identity.loggedIn) {
        throw new Error('Qoder sign-in finished, but no authenticated Qoder session was found.')
      }
      const now = Date.now()
      const nextAccounts = this.store.getSettings().qoderManagedAccounts.map((entry) =>
        entry.id === accountId
          ? {
              ...entry,
              email: qoderIdentityLabel(auth.identity),
              username: auth.identity.username,
              userType: auth.identity.userType,
              orgId: auth.identity.orgId,
              updatedAt: now,
              lastAuthenticatedAt: now
            }
          : entry
      )
      this.store.updateSettings({ qoderManagedAccounts: nextAccounts })
      this.rateLimits.invalidateQoderState()
      void this.rateLimits.refreshQoderOnly()
      return this.listAccounts()
    })
  }

  async selectAccount(accountId: string | null): Promise<QoderRateLimitAccountsState> {
    this.cancelPendingLogin()
    return this.serializeMutation(async () => {
      const settings = this.store.getSettings()
      if (accountId !== null && !settings.qoderManagedAccounts.some((e) => e.id === accountId)) {
        throw new Error('Qoder managed account not found.')
      }
      if (settings.activeQoderManagedAccountId !== accountId) {
        this.store.updateSettings({ activeQoderManagedAccountId: accountId })
        this.notifySelectionApplied(accountId)
        this.rateLimits.invalidateQoderState()
        void this.rateLimits.refreshQoderOnly()
      }
      return this.listAccounts()
    })
  }

  async renameAccount(
    accountId: string,
    displayName: string | null
  ): Promise<QoderRateLimitAccountsState> {
    const settings = this.store.getSettings()
    if (!settings.qoderManagedAccounts.some((entry) => entry.id === accountId)) {
      throw new Error('Qoder managed account not found.')
    }
    const nextNames = withManagedAccountDisplayName(
      settings.managedAccountDisplayNames,
      'qoder',
      accountId,
      normalizeManagedAccountDisplayName(displayName)
    )
    if (nextNames) {
      this.store.updateSettings({ managedAccountDisplayNames: nextNames })
    }
    return this.listAccounts()
  }

  async removeAccount(accountId: string): Promise<QoderRateLimitAccountsState> {
    this.cancelPendingLogin()
    return this.serializeMutation(async () => {
      const settings = this.store.getSettings()
      const target = settings.qoderManagedAccounts.find((entry) => entry.id === accountId)
      if (!target) {
        throw new Error('Qoder managed account not found.')
      }
      const wasActive = settings.activeQoderManagedAccountId === accountId
      const nextNames = withManagedAccountDisplayName(
        settings.managedAccountDisplayNames,
        'qoder',
        accountId,
        null
      )
      this.store.updateSettings({
        qoderManagedAccounts: settings.qoderManagedAccounts.filter((e) => e.id !== accountId),
        ...(wasActive ? { activeQoderManagedAccountId: null } : {}),
        ...(nextNames ? { managedAccountDisplayNames: nextNames } : {})
      })
      try {
        this.configPaths.safeRemove(target.managedConfigDir, target.id)
      } catch (error) {
        console.warn('[qoder-accounts] Could not delete managed config directory:', error)
      }
      if (wasActive) {
        this.notifySelectionApplied(null)
        this.rateLimits.invalidateQoderState()
        void this.rateLimits.refreshQoderOnly()
      }
      return this.listAccounts()
    })
  }

  private async runLogin(managedConfigDir: string): Promise<void> {
    try {
      await runQoderLoginSession(managedConfigDir, {
        setCancel: (cancel) => {
          this.cancelPendingQoderLogin = cancel
        },
        onAuthUrl: (url) => this.setPendingLoginUrl(url)
      })
    } finally {
      this.cancelPendingQoderLogin = null
      this.setPendingLoginUrl(null)
    }
  }
}
