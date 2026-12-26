import { lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { listClaudeProfileHomesWithCompletenessAsync } from '../claude-profile-homes'
import type { ClaudeProfileRouter } from '../routing/claude-profile-router'

type ManagedAccount = { id: string; managedAuthRuntime?: 'host' | 'wsl' }
type SettingsRouter = Pick<ClaudeProfileRouter, 'systemDefaultHome' | 'prepareAccount'>

export class ClaudeProfileSettingsRefresher {
  private readonly pendingSettings = new Set<string>()
  private discoveryPending = false
  private readonly refreshing = new Map<string, Promise<void>>()
  private readonly removing = new Set<string>()
  private discoveryGeneration = 0

  constructor(
    private readonly dataRoot: string,
    private readonly getManagedAccounts: () => readonly ManagedAccount[],
    private readonly router: SettingsRouter
  ) {}

  retry(): Promise<void> {
    return this.refresh(this.discoveryPending ? undefined : this.pendingSettings)
  }

  async removeAccount(accountId: string, remove: () => Promise<void>): Promise<void> {
    this.discoveryGeneration += 1
    this.removing.add(accountId)
    try {
      await this.refreshing.get(accountId)?.catch(() => {})
      await remove()
      this.pendingSettings.delete(accountId)
    } finally {
      this.removing.delete(accountId)
      this.discoveryGeneration += 1
    }
  }

  async refresh(accountIds?: Iterable<string>): Promise<void> {
    const source = join(this.router.systemDefaultHome(), 'settings.json')
    try {
      await lstat(source)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return
      }
      this.discoveryPending = true
      throw error
    }
    const generation = this.discoveryGeneration
    const removingAtDiscovery = new Set(this.removing)
    const discovery =
      accountIds === undefined
        ? await listClaudeProfileHomesWithCompletenessAsync(this.dataRoot)
        : null
    if (generation !== this.discoveryGeneration) {
      this.discoveryPending = true
      throw new Error('Claude profile discovery changed during refresh')
    }
    this.discoveryPending = discovery !== null && !discovery.complete
    const managedHostAccountIds = new Set(
      this.getManagedAccounts()
        .filter((account) => account.managedAuthRuntime !== 'wsl')
        .map((account) => account.id)
    )
    const ids = (
      discovery ? discovery.homes.map((home) => basename(dirname(home))) : [...(accountIds ?? [])]
    ).filter(
      (accountId) =>
        managedHostAccountIds.has(accountId) &&
        !removingAtDiscovery.has(accountId) &&
        !this.removing.has(accountId)
    )
    let failed = false
    await Promise.all(ids.map((accountId) => this.refreshSetting(accountId)))
    if (generation !== this.discoveryGeneration) {
      this.discoveryPending = true
      throw new Error('Claude profile discovery changed during refresh')
    }
    for (const accountId of ids) {
      if (this.pendingSettings.has(accountId)) {
        failed = true
      }
    }
    if (failed || this.discoveryPending) {
      throw new Error('Some Claude profile settings could not be refreshed')
    }
  }

  private refreshSetting(accountId: string): Promise<void> {
    const active = this.refreshing.get(accountId)
    if (active) {
      return active
    }
    const run = (async () => {
      if (this.removing.has(accountId)) {
        return
      }
      try {
        await this.router.prepareAccount(accountId, 'refresh')
        this.pendingSettings.delete(accountId)
      } catch (error) {
        this.pendingSettings.add(accountId)
        console.warn(`[claude-profile] Could not refresh ${accountId}/settings.json:`, error)
      }
    })().finally(() => this.refreshing.delete(accountId))
    this.refreshing.set(accountId, run)
    return run
  }
}
