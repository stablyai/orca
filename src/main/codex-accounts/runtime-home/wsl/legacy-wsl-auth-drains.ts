import { isDeepStrictEqual } from 'node:util'
import {
  getCodexSelectionLaneKey,
  getWslSelectionKey,
  type CodexAccountSelectionTarget
} from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { hasRecordedLegacyWslCodexPane } from '../../../codex/configuration/homes/codex-pane-account-registry'
import type { Store } from '../../../persistence/loading-store/store'
import { getDefaultWslDistro, getWslHome } from '../../../wsl/discovery/distro-catalog'
import { isWslDistroRunning } from '../../../wsl/discovery/wsl-background-distro-gate'
import {
  findCodexAccount,
  normalizeCodexRuntimeSelection
} from '../../account-management/runtime-selection'
import {
  codexAuthMatchesSystemDefaultIdentity,
  readCodexAuthIdentity
} from '../../credentials/codex-auth-identity'
import {
  noteNothingAfterFailedDrain,
  type LegacyWslAuthDrainStartOptions,
  type LegacyWslRuntimeAuthDestinationResult
} from '../../legacy-wsl-auth-drain/legacy-wsl-auth-drain-outcomes'
import type { PaneStartWatch } from '../../legacy-wsl-auth-drain/pane-start-watch'
import type { WslCodexAuthRead } from './wsl-codex-auth-batch-reader'
import { getWslSystemCodexHomePath } from './wsl-codex-home-paths'
import { findManagedAccountForRuntimeAuth, getWslManagedHomeIdentity } from './wsl-managed-accounts'

/** Moves logins that panes refreshed in a distro's retired shared home to the home that owns them. */
export class LegacyWslAuthDrains {
  constructor(private readonly store: Pick<Store, 'getSettings'>) {}

  start(
    target: CodexAccountSelectionTarget,
    options: LegacyWslAuthDrainStartOptions = {}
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
    return import('../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain')
      .then(({ startLegacyWslRuntimeAuthDrain }) =>
        startLegacyWslRuntimeAuthDrain(
          {
            distro,
            guestHomeLinuxPath,
            legacyPanePresent,
            resolveDestination: (runtimeAuthContents) =>
              this.resolveDestination(distro, runtimeAuthContents, Boolean(options.unknownError))
          },
          options
        )
      )
      .catch((error: unknown) => {
        const watch = options.paneStartWatch
        if (!watch) {
          throw error
        }
        return this.drainAfterSlowStart(target, {
          watch,
          distro,
          guestHomeLinuxPath,
          error,
          askedHome: options.askedHome,
          codexHome: options.codexHome
        })
      })
  }

  /** Once WSL answers, does what a retry would, unless there is no old login to move. */
  private async drainAfterSlowStart(
    target: CodexAccountSelectionTarget,
    failed: {
      watch: PaneStartWatch
      distro: string
      guestHomeLinuxPath: string
      error: unknown
      askedHome?: string | null
      codexHome?: () => string | null
    }
  ): Promise<void> {
    const { distro } = failed
    const { waitForSlowWslStart } = await import('../../legacy-wsl-auth-drain/slow-wsl-start-wait')
    let { drainNeeded } = await waitForSlowWslStart(failed)
    if (!drainNeeded) {
      const [{ runningLegacyWslRuntimeAuthDrain }, { LegacyWslInspectNotStartedError }] =
        await Promise.all([
          import('../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-drain'),
          import('../../legacy-wsl-auth-drain/legacy-wsl-runtime-auth-inspect-outcome')
        ])
      // Someone else's drain may still be moving the login that was not in its old place.
      const running = runningLegacyWslRuntimeAuthDrain(distro)
      if (!running) {
        noteNothingAfterFailedDrain(distro.trim().toLowerCase())
      }
      await running?.then(
        (status) => {
          drainNeeded = status === 'unknown'
        },
        (error: unknown) => {
          drainNeeded = !(error instanceof LegacyWslInspectNotStartedError)
        }
      )
    }
    failed.watch.signal.throwIfAborted()
    if (!drainNeeded) {
      return
    }
    const homes = (): unknown => [failed.codexHome?.(), this.accountHomeKeys(distro)]
    const homesBefore = homes()
    await this.start(target, {
      throwOnFailure: true,
      unknownError: failed.error,
      askedHome: failed.askedHome,
      codexHome: failed.codexHome,
      signal: failed.watch.signal
    }).finally(() => failed.watch.signal.throwIfAborted())
    if (!isDeepStrictEqual(homes(), homesBefore)) {
      // The login may have been moved past a home that came, or was selected, meanwhile.
      throw new Error(errorMessage(failed.error))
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

  /** `strict`: whatever can't be read whole, or changed meanwhile, may own the login. */
  private async resolveDestination(
    distro: string,
    runtimeAuthContents: string,
    strict: boolean
  ): Promise<LegacyWslRuntimeAuthDestinationResult> {
    const accountHomes = this.accountHomes(distro)
    const keysBefore = this.accountHomeKeys(distro)
    const accounts = accountHomes.map(({ account }) => account)
    const systemHome = getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro })
    const parsedSystemHome = systemHome ? parseWslUncPath(systemHome) : null
    let reads: WslCodexAuthRead[]
    try {
      const { readWslCodexAuths } = await import('./wsl-codex-auth-batch-reader')
      reads = await readWslCodexAuths(
        distro,
        [
          ...accountHomes.map(({ linuxPath }) => linuxPath),
          ...(parsedSystemHome ? [parsedSystemHome.linuxPath] : [])
        ],
        strict
      )
    } catch {
      reads = accountHomes.map(() => ({ kind: 'unreadable' }))
      if (parsedSystemHome) {
        reads.push({ kind: 'unreadable' })
      }
    }
    if (
      strict &&
      (!readCodexAuthIdentity(runtimeAuthContents) ||
        !isDeepStrictEqual(this.accountHomeKeys(distro), keysBefore))
    ) {
      return null
    }
    if (strict) {
      // Caught half-written.
      reads = reads.map((read) =>
        read.kind === 'present' && !readCodexAuthIdentity(read.contents)
          ? { kind: 'unreadable' }
          : read
      )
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
      return systemAuth.kind === 'missing' ? 'no-matching-login' : null
    }
    return codexAuthMatchesSystemDefaultIdentity(runtimeAuthContents, systemAuth.contents)
      ? { authContents: systemAuth.contents, linuxHomePath: parsedSystemHome.linuxPath }
      : 'no-matching-login'
  }

  private accountHomeKeys(distro: string): string[] {
    return this.accountHomes(distro).map(({ account, linuxPath }) => `${account.id}\0${linuxPath}`)
  }

  private accountHomes(distro: string): { account: CodexManagedAccount; linuxPath: string }[] {
    return this.store.getSettings().codexManagedAccounts.flatMap((account) => {
      const wslHome = getWslManagedHomeIdentity(account)
      return wslHome?.distro.toLowerCase() === distro.toLowerCase()
        ? [{ account, linuxPath: wslHome.linuxHomePath }]
        : []
    })
  }
}
