import {
  isExternalAntigravityAccountId,
  type EffectiveUsageSource,
  type ExternalUsageCommandConfig
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type {
  AntigravityAccountUsage,
  AntigravityTargetUsageRead,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  externalUsageCommandKey,
  type ExternalUsageEntriesRead
} from '../providers/external/external-usage-runner'
import {
  findExternalEntryForAntigravityAccount,
  isExternalUsageReading,
  toExternalAntigravityAccountRow,
  toExternalUsageErrorReading,
  toProviderRateLimitsFromExternal
} from '../providers/external/external-usage-types'

type ExternalAntigravityAccount = Pick<
  AntigravityAccountUsage,
  'accountId' | 'email' | 'displayName'
>
type ExternalReadsByCommand = ReadonlyMap<string, ExternalUsageEntriesRead>
type ExternalAntigravityReadOptions = { signal?: AbortSignal; force?: boolean }

const ANTIGRAVITY_EXTERNAL_PROVENANCE = 'external'

/** Per-account external sources for Antigravity, whose accounts come from its own CLI rather than Orca. */
export class ExternalAntigravityUsage {
  private readsByCommand: ExternalReadsByCommand = new Map()
  private refreshGeneration = 0

  constructor(
    private readonly deps: {
      resolveSource: (accountId: string | null) => EffectiveUsageSource
      accountOverrideIds: () => string[]
      readEntries: (
        config: ExternalUsageCommandConfig,
        options: ExternalAntigravityReadOptions
      ) => Promise<ExternalUsageEntriesRead>
    }
  ) {}

  clear(): void {
    this.readsByCommand = new Map()
    this.refreshGeneration += 1
  }

  /**
   * Runs each distinct command the accounts and the provider default resolve to, replacing earlier output.
   * @example await external.antigravity.refresh(accounts.list, { force: true })
   */
  async refresh(
    accounts: readonly AntigravityAccountUsage[],
    options: ExternalAntigravityReadOptions
  ): Promise<void> {
    const generation = ++this.refreshGeneration
    const reads = await this.readCommands(this.commandsInUse(accounts), options)
    // Why replace: a superseded command's entries must never be published under a newer configuration.
    if (generation === this.refreshGeneration && !options.signal?.aborted) {
      this.readsByCommand = reads
    }
  }

  /** The externally sourced reading for an account, or null when it is native or its command never ran. */
  readingFor(account: ExternalAntigravityAccount | null): ProviderRateLimits | null {
    return this.readingFromReads(this.readsByCommand, account)
  }

  fallsBackToNative(account: ExternalAntigravityAccount | null): boolean {
    const source = this.deps.resolveSource(account?.accountId ?? null)
    return source.mode === 'external' && source.external.fallbackToNative === true
  }

  /** Native probes stay off for external accounts unless their command failed and fallback is on. */
  skipsNativeProbe(account: ExternalAntigravityAccount): boolean {
    const source = this.deps.resolveSource(account.accountId)
    if (source.mode === 'native') {
      return false
    }
    return !source.external.fallbackToNative || this.readingFor(account)?.status === 'ok'
  }

  mergeAccounts(accounts: readonly AntigravityAccountUsage[]): AntigravityAccountUsage[] {
    return this.mergeRows(this.readsByCommand, accounts, Date.now())
  }

  /** A WSL distro's read: skips the native probe only when every configured source is external without fallback. */
  async readTargetUsage(
    readNative: () => Promise<AntigravityTargetUsageRead>,
    options: ExternalAntigravityReadOptions
  ): Promise<AntigravityTargetUsageRead> {
    const native = this.replacesEveryNativeRead()
      ? { reading: null, accounts: [] }
      : await readNative()
    const reads = await this.readCommands(this.commandsInUse(native.accounts), options)
    const active = native.accounts.find((account) => account.active) ?? null
    const external = this.readingFromReads(reads, active)
    const keepNative =
      native.reading !== null && external?.status !== 'ok' && this.fallsBackToNative(active)
    return {
      reading: external && !keepNative ? external : native.reading,
      accounts: this.mergeRows(reads, native.accounts, Date.now())
    }
  }

  private replacesEveryNativeRead(): boolean {
    return [null, ...this.deps.accountOverrideIds()].every((accountId) => {
      const source = this.deps.resolveSource(accountId)
      return source.mode === 'external' && !source.external.fallbackToNative
    })
  }

  private commandsInUse(
    accounts: readonly AntigravityAccountUsage[]
  ): Map<string, ExternalUsageCommandConfig> {
    const accountIds = accounts
      .map((account) => account.accountId)
      .filter((accountId) => !isExternalAntigravityAccountId(accountId))
    const commands = new Map<string, ExternalUsageCommandConfig>()
    for (const accountId of [null, ...accountIds]) {
      const source = this.deps.resolveSource(accountId)
      if (source.mode === 'native') {
        continue
      }
      const key = externalUsageCommandKey(source.external)
      const known = commands.get(key)
      // Why the shorter TTL: accounts sharing one command each get output at least as fresh as they asked.
      if (!known || (source.external.cacheTtlSeconds ?? 0) < (known.cacheTtlSeconds ?? 0)) {
        commands.set(key, source.external)
      }
    }
    return commands
  }

  private async readCommands(
    commands: ReadonlyMap<string, ExternalUsageCommandConfig>,
    options: ExternalAntigravityReadOptions
  ): Promise<Map<string, ExternalUsageEntriesRead>> {
    const reads = await Promise.all(
      [...commands].map(async ([key, config]): Promise<[string, ExternalUsageEntriesRead]> => [
        key,
        await this.deps.readEntries(config, options)
      ])
    )
    return new Map(reads)
  }

  private readingFromReads(
    reads: ExternalReadsByCommand,
    account: ExternalAntigravityAccount | null
  ): ProviderRateLimits | null {
    const source = this.deps.resolveSource(account?.accountId ?? null)
    if (source.mode === 'native') {
      return null
    }
    const read = reads.get(externalUsageCommandKey(source.external))
    if (!read) {
      return null
    }
    const hint = { accountId: account?.accountId ?? null }
    if (!read.ok) {
      return toAntigravityErrorReading(read.error, hint.accountId)
    }
    const entry = findExternalEntryForAntigravityAccount(
      read.entries,
      account,
      source.external.accountSelector
    )
    if (!entry) {
      const label = account?.email ?? account?.displayName ?? 'the active account'
      return toAntigravityErrorReading(
        `External usage command returned no Antigravity entry for ${label}.`,
        hint.accountId
      )
    }
    return toProviderRateLimitsFromExternal(entry, hint, ANTIGRAVITY_EXTERNAL_PROVENANCE)
  }

  private mergeRows(
    reads: ExternalReadsByCommand,
    accounts: readonly AntigravityAccountUsage[],
    now: number
  ): AntigravityAccountUsage[] {
    // Why drop external rows first: each snapshot rebuilds them, so vanished accounts disappear.
    const nativeRows = accounts.filter(
      (account) => !isExternalAntigravityAccountId(account.accountId)
    )
    const merged = nativeRows.map((row) => this.mergeNativeRow(reads, row))
    return [...merged, ...this.unclaimedDefaultRows(reads, nativeRows, now)]
  }

  private mergeNativeRow(
    reads: ExternalReadsByCommand,
    row: AntigravityAccountUsage
  ): AntigravityAccountUsage {
    if (this.deps.resolveSource(row.accountId).mode === 'native') {
      // Why: a reading left by an earlier external source is not this account's native usage.
      return isExternalUsageReading(row.rateLimits) ? { ...row, rateLimits: null } : row
    }
    const external = this.readingFromReads(reads, row)
    if (!external) {
      return row
    }
    const keepNative =
      external.status !== 'ok' &&
      this.fallsBackToNative(row) &&
      row.rateLimits !== null &&
      !isExternalUsageReading(row.rateLimits)
    return keepNative ? row : { ...row, rateLimits: external }
  }

  private unclaimedDefaultRows(
    reads: ExternalReadsByCommand,
    nativeRows: readonly AntigravityAccountUsage[],
    now: number
  ): AntigravityAccountUsage[] {
    const source = this.deps.resolveSource(null)
    const read =
      source.mode === 'external' ? reads.get(externalUsageCommandKey(source.external)) : null
    if (!read?.ok) {
      return []
    }
    const claimed = new Set(
      nativeRows.map((row) => findExternalEntryForAntigravityAccount(read.entries, row)?.id)
    )
    return read.entries
      .filter((entry) => !claimed.has(entry.id))
      .map((entry) => toExternalAntigravityAccountRow(entry, now))
  }
}

function toAntigravityErrorReading(error: string, accountId: string | null): ProviderRateLimits {
  return toExternalUsageErrorReading(
    'antigravity',
    error,
    { accountId },
    ANTIGRAVITY_EXTERNAL_PROVENANCE,
    Date.now()
  )
}
