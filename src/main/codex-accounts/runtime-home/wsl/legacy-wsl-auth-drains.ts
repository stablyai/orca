import {
  getCodexSelectionLaneKey,
  getWslSelectionKey,
  type CodexAccountSelectionTarget
} from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { hasRecordedLegacyWslCodexPane } from '../../../codex/configuration/homes/codex-pane-account-registry'
import type { Store } from '../../../persistence/loading-store/store'
import { getDefaultWslDistro, getWslHome } from '../../../wsl/discovery/distro-catalog'
import { isWslDistroRunning } from '../../../wsl/discovery/wsl-background-distro-gate'
import { writeOnceWslDistroRuns } from '../../../wsl/discovery/wsl-write-once-running'
import {
  findCodexAccount,
  normalizeCodexRuntimeSelection
} from '../../account-management/runtime-selection'
import { codexAuthMatchesSystemDefaultIdentity } from '../../credentials/codex-auth-identity'
import type { LegacyWslRuntimeAuthDestination } from '../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain'
import type { WslCodexAuthRead } from './wsl-codex-auth-batch-reader'
import { getWslSystemCodexHomePath } from './wsl-codex-home-paths'
import { findManagedAccountForRuntimeAuth, getWslManagedHomeIdentity } from './wsl-managed-accounts'

/** Moves logins that panes refreshed in a distro's retired shared home to the home that owns them. */
export class LegacyWslAuthDrains {
  constructor(private readonly store: Pick<Store, 'getSettings'>) {}

  start(
    target: CodexAccountSelectionTarget,
    options: { throwOnFailure?: boolean } = {}
  ): Promise<void> {
    if (process.platform !== 'win32') {
      return Promise.resolve()
    }
    const distro = target.wslDistro?.trim() || getDefaultWslDistro()
    if (!distro) {
      return Promise.resolve()
    }
    const guestHome = getWslHome(distro)
    const guestHomeLinuxPath = guestHome ? toLinuxPath(guestHome).trim() : ''
    if (!guestHomeLinuxPath.startsWith('/')) {
      return Promise.resolve()
    }
    let legacyPanePresent = true
    try {
      legacyPanePresent = hasRecordedLegacyWslCodexPane(getCodexSelectionLaneKey(target))
    } catch (error) {
      // Unknown pane liveness preserves source auth while allowing promotion before direct-home launch.
      console.warn('[codex-wsl-auth-drain] Pane registry unavailable; preserving source:', error)
    }
    return import('../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain').then(
      ({ startLegacyWslRuntimeAuthDrain }) =>
        startLegacyWslRuntimeAuthDrain(
          {
            distro,
            guestHomeLinuxPath,
            legacyPanePresent,
            resolveDestination: (runtimeAuthContents) =>
              this.resolveDestination(distro, runtimeAuthContents)
          },
          options
        )
    )
  }

  /** A selection must not start a stopped distro; a launch there drains before it spawns. */
  async startOnceRunning(target: CodexAccountSelectionTarget): Promise<void> {
    const distro = target.wslDistro?.trim() || getDefaultWslDistro()
    if (process.platform === 'win32' && distro) {
      await writeOnceWslDistroRuns(distro, 'codex-legacy-login', () => this.start(target))
    }
  }

  /** Preserve refreshed auth from retained legacy WSL panes before restart. */
  async drainRunningDistrosBeforeRestart(): Promise<void> {
    if (process.platform !== 'win32') {
      return
    }
    const settings = this.store.getSettings()
    const drains: Promise<void>[] = []
    for (const [selectedDistroKey, accountId] of Object.entries(
      normalizeCodexRuntimeSelection(settings).wsl
    )) {
      if (!accountId) {
        continue
      }
      const account = findCodexAccount(settings.codexManagedAccounts, accountId)
      if (!account || account.managedHomeRuntime !== 'wsl') {
        continue
      }
      const distro =
        selectedDistroKey === getWslSelectionKey(null)
          ? account.wslDistro?.trim() || null
          : selectedDistroKey.trim() || null
      if (distro) {
        // Stopped distros have no live panes to drain; their next launch drains before spawning.
        drains.push(
          isWslDistroRunning(distro).then((running) =>
            running ? this.start({ runtime: 'wsl', wslDistro: distro }) : undefined
          )
        )
      }
    }
    await Promise.all(drains)
  }

  private async resolveDestination(
    distro: string,
    runtimeAuthContents: string
  ): Promise<LegacyWslRuntimeAuthDestination | null> {
    const accountHomes = this.store.getSettings().codexManagedAccounts.flatMap((account) => {
      const wslHome = getWslManagedHomeIdentity(account)
      return wslHome?.distro.toLowerCase() === distro.toLowerCase()
        ? [{ account, linuxPath: wslHome.linuxHomePath }]
        : []
    })
    const accounts = accountHomes.map(({ account }) => account)
    const systemHome = getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro })
    const parsedSystemHome = systemHome ? parseWslUncPath(systemHome) : null
    let reads: WslCodexAuthRead[]
    try {
      const { readWslCodexAuths } = await import('./wsl-codex-auth-batch-reader')
      reads = await readWslCodexAuths(distro, [
        ...accountHomes.map(({ linuxPath }) => linuxPath),
        ...(parsedSystemHome ? [parsedSystemHome.linuxPath] : [])
      ])
    } catch {
      reads = accountHomes.map(() => ({ kind: 'unreadable' }))
      if (parsedSystemHome) {
        reads.push({ kind: 'unreadable' })
      }
    }
    const authReads = new Map<string, WslCodexAuthRead>(
      accountHomes.map(({ account }, index) => [account.id, reads[index] ?? { kind: 'unreadable' }])
    )
    const match = findManagedAccountForRuntimeAuth(runtimeAuthContents, accounts, authReads)
    if (match.kind === 'ambiguous') {
      return null
    }
    if (match.kind === 'matched') {
      const accountHome = accountHomes.find(({ account }) => account.id === match.account.id)
      if (!accountHome) {
        return null
      }
      return {
        authContents: match.managedAuthContents,
        linuxHomePath: accountHome.linuxPath
      }
    }

    if (!systemHome || !parsedSystemHome) {
      return null
    }
    const systemAuth = reads[accountHomes.length] ?? { kind: 'unreadable' }
    if (systemAuth.kind !== 'present') {
      return null
    }
    return codexAuthMatchesSystemDefaultIdentity(runtimeAuthContents, systemAuth.contents)
      ? { authContents: systemAuth.contents, linuxHomePath: parsedSystemHome.linuxPath }
      : null
  }
}
