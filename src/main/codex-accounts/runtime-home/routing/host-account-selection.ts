import { statSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import type { Store } from '../../../persistence/loading-store/store'
import {
  findCodexAccount,
  normalizeCodexRuntimeSelection
} from '../../account-management/runtime-selection'
import { resolveHostCodexManagedHomeVerdict } from '../../managed-homes/host-codex-managed-home-ownership'
import type { SharedMirrorBaseline } from '../credentials/shared-mirror-baseline'
import type { CodexSelfContainedManagedHomeResolution } from '../runtime-home-service-types'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import { writeCodexHostSelectionPointer } from '../codex-profile-pointer'
import { getWslManagedHomePath } from '../wsl/wsl-managed-accounts'
import {
  managedHomeOwnershipOptions,
  resolveSelfContainedManagedHomeAsync,
  toSelfContainedManagedHomeResolution
} from './self-contained-managed-home-resolution'

/** Which account host Codex runs as, and which account homes Orca may trust. */
export class HostAccountSelection {
  constructor(
    private readonly store: Pick<Store, 'getSettings' | 'updateSettings'>,
    private readonly layout: Pick<
      SharedCodexHomeLayout,
      'getManagedAccountsRoot' | 'getHostSelectionPointerPath'
    >,
    private readonly baseline: Pick<SharedMirrorBaseline, 'releaseSelfContainedAccount'>
  ) {}

  // Host accounts refresh auth in separate homes so concurrent accounts cannot race one auth.json.
  getSelfContainedAccount(): CodexManagedAccount | null {
    const settings = this.store.getSettings()
    const account = findCodexAccount(
      settings.codexManagedAccounts,
      normalizeCodexRuntimeSelection(settings).host
    )
    if (!account || getWslManagedHomePath(account)) {
      return null
    }
    return account
  }

  // Custom CODEX_HOME overrides keep system-default launches on the mirror for legacy cleanup.
  isSystemDefaultRealHomeSelected(launchEnv?: NodeJS.ProcessEnv): boolean {
    return (
      normalizeCodexRuntimeSelection(this.store.getSettings()).host === null &&
      !hasCustomCodexHomeOverrideForLaunch(launchEnv)
    )
  }

  /** Trusted homes of every account, WSL ones included. */
  getAccountHomes(): string[] {
    const settings = this.store.getSettings()
    const homes: string[] = []
    let hostAccountsRootMissing: boolean | undefined
    for (const account of settings.codexManagedAccounts) {
      const wslHome = getWslManagedHomePath(account)
      if (wslHome) {
        homes.push(wslHome)
        continue
      }
      // A missing accounts root makes per-account ownership reads and warnings unnecessary.
      hostAccountsRootMissing ??= this.isManagedAccountsRootDefinitivelyAbsent()
      if (hostAccountsRootMissing) {
        continue
      }
      const trustedHome = this.getTrustedHomePath(account)
      if (trustedHome) {
        homes.push(trustedHome)
      }
    }
    return homes
  }

  private isManagedAccountsRootDefinitivelyAbsent(): boolean {
    try {
      statSync(this.layout.getManagedAccountsRoot())
      return false
    } catch (error) {
      // Any other read error stays with the ownership check, which reports it as indeterminate.
      return isDefinitiveAbsence(error)
    }
  }

  getTrustedHostHomes(): string[] {
    const settings = this.store.getSettings()
    const homes: string[] = []
    for (const account of settings.codexManagedAccounts) {
      if (getWslManagedHomePath(account)) {
        continue
      }
      const trustedHome = this.getTrustedHomePath(account)
      if (trustedHome) {
        homes.push(trustedHome)
      }
    }
    return homes
  }

  /** Only `untrusted` permits deselection; `indeterminate` must preserve durable state. */
  resolveHome(account: CodexManagedAccount): CodexSelfContainedManagedHomeResolution {
    return toSelfContainedManagedHomeResolution(
      account,
      resolveHostCodexManagedHomeVerdict(
        managedHomeOwnershipOptions(account, this.layout.getManagedAccountsRoot())
      )
    )
  }

  resolveHomeAsync(account: CodexManagedAccount): Promise<CodexSelfContainedManagedHomeResolution> {
    return resolveSelfContainedManagedHomeAsync(account, this.layout.getManagedAccountsRoot())
  }

  /** Read-only callers that mutate nothing and simply skip an unusable home. */
  getTrustedHomePath(account: CodexManagedAccount): string | null {
    const resolved = this.resolveHome(account)
    return resolved.kind === 'owned' ? resolved.homePath : null
  }

  clear(account: CodexManagedAccount, reason = 'home is invalid'): void {
    console.warn(`[codex-runtime-home] Active managed account ${reason}, clearing selection`)
    const settings = this.store.getSettings()
    if (normalizeCodexRuntimeSelection(settings).host !== account.id) {
      return
    }
    this.deselect(settings)
    this.baseline.releaseSelfContainedAccount()
  }

  private pointerWrite = Promise.resolve()

  waitForSelectionPointer(): Promise<void> {
    return this.pointerWrite
  }

  writeSelectionPointer(selectedHomePath: string | null): void {
    const hasHostManagedAccounts = this.store
      .getSettings()
      .codexManagedAccounts.some((account) => !getWslManagedHomePath(account))
    const path = this.layout.getHostSelectionPointerPath()
    // Serialize publication and removal so a slower previous switch cannot win.
    this.pointerWrite = this.pointerWrite
      .then(() => writeCodexHostSelectionPointer(path, hasHostManagedAccounts, selectedHomePath))
      .catch((error) => {
        console.warn('[codex-runtime-home] Could not update the Codex account pointer:', error)
      })
  }

  deselect(settings: GlobalSettings): void {
    this.store.updateSettings({
      activeCodexManagedAccountId: null,
      activeCodexManagedAccountIdsByRuntime: {
        ...normalizeCodexRuntimeSelection(settings),
        host: null
      }
    })
    this.writeSelectionPointer(null)
  }
}
