// Decides when an installed copy is brought up to date without a click: a runtime that follows its
// latest release retries hourly in memory; one kept at its pin keeps a record on disk.

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import type {
  ManagedRuntimeInstallState,
  ManagedRuntimeOperation
} from '#shared/agent-launch/installation/managed-runtime-install'
import {
  autoUpdateRecordFile,
  PinnedRuntimeAutoUpdate,
  type InstalledRelease,
  type InstallOutcome
} from './managed-runtime-auto-update'
import {
  RUNTIME_RELEASE_RECEIPT,
  runtimeReleaseId,
  type ManagedRuntime,
  type ManagedRuntimePin
} from './managed-runtime-release'
import { isFinalInstallFailure, ReleaseLookupError } from './managed-runtime-release-install'

const LATEST_RETRY_MS = 60 * 60_000
// An install nobody asked for keeps this much more free than one the user started: the old release
// stays until the next start (about 1.7 GB under the root on Linux), and the user's own work needs room.
const AUTOMATIC_FREE_SPACE_MARGIN_BYTES = 2 * 1024 ** 3

/** What an install run carries about the automatic check. */
export type AutomaticRunFlags = {
  /** Started by the automatic check and not joined by the user's Update: the kill switch may stop it. */
  automatic?: true
  /** Its attempt was counted when the check took it. */
  counted?: true
  /** Stopped because automatic updates were turned off, not declined by the user. */
  stoppedBySwitch?: true
  /** Failed in a way that will recur, so no automatic attempt follows. */
  finalFailure?: true
  unwatch?: () => void
  /** Why the install failed. */
  failure?: unknown
}

export type AutomaticInstall = {
  automatic?: true
  /** Told how the run ended once it is over; nothing waits for it. */
  onSettled?: (run: AutomaticRunFlags & { committed: boolean; controller: AbortController }) => void
}

/** What the updater reads from, and starts installs on, in its installation. */
type AutoUpdateHost = {
  enabled(): boolean
  busy(): boolean
  hostHasBuild?(): boolean
  /** Fresh status; `source` says whether new chats run Orca's copy. */
  status(): Promise<ManagedRuntimeInstallState>
  install(options?: AutomaticInstall): ManagedRuntimeOperation
  /** Told when automatic updates are turned off; returns an unsubscribe. */
  watchEnabled?: (onDisabled: () => void) => () => void
  /** Clients re-read status: what it reports has changed without an operation changing. */
  changed(): void
}

export class ManagedRuntimeAutoUpdater {
  /** One attempt per release per hour, so a failing update isn't redownloaded on every use. */
  private lastLatest: { version: string; at: number } | null = null
  private readonly pinned: PinnedRuntimeAutoUpdate | null
  /** Whether this process has run its check; until then a due pinned update is still coming. */
  private checked = false
  private checking = false
  /** Whether status told clients an update is pending, so they left Update out. */
  private reportedPending = false

  constructor(
    private readonly runtime: ManagedRuntime,
    private readonly root: string,
    private readonly host: AutoUpdateHost
  ) {
    this.pinned = runtime.updatesToPin
      ? new PinnedRuntimeAutoUpdate(autoUpdateRecordFile(root))
      : null
  }

  /** Bring Orca's own copy to the latest or pinned release; installs when missing only if asked,
   *  never touches a user's own, and leaves unused copies alone. */
  async updateIfBehind(
    publishedRelease: () => Promise<boolean>,
    onSettled?: AutomaticInstall['onSettled'],
    options?: { installIfMissing?: boolean }
  ): Promise<void> {
    const { runtime, host, pinned, reportedPending } = this
    const installIfMissing = options?.installIfMissing === true
    if (this.checking) {
      return
    }
    this.checking = true
    this.checked = true
    this.reportedPending = false
    let started = false
    let before: { pin: ManagedRuntimePin | null; hostHasBuild: boolean | undefined } | null = null
    try {
      if ((!runtime.refreshPin && !pinned) || host.busy() || !host.enabled()) {
        return
      }
      if (!installIfMissing && (!(await publishedRelease()) || host.busy() || !host.enabled())) {
        return
      }
      if (runtime.refreshPin) {
        if (
          installIfMissing &&
          this.lastLatest?.version === '' &&
          Date.now() - this.lastLatest.at < LATEST_RETRY_MS
        ) {
          return
        }
        before = { pin: runtime.pin(), hostHasBuild: host.hostHasBuild?.() }
        const refreshed = await this.refreshLatest()
        if (refreshed.aborted || host.busy() || !host.enabled()) {
          return
        }
        if (refreshed.error !== undefined) {
          if (installIfMissing) {
            this.lastLatest = { version: '', at: Date.now() }
          }
          if (onSettled && runtime.pin() === null) {
            const failure = new ReleaseLookupError(String(refreshed.error), {
              cause: refreshed.error
            })
            try {
              onSettled({ committed: false, controller: new AbortController(), failure })
            } catch (error) {
              console.warn('[managed-runtime] result not reported:', error)
            }
          }
          return
        }
      }
      started = await this.installIfBehind(onSettled, installIfMissing)
    } finally {
      this.checking = false
      // A check that installs publishes its operation and the newly known release together.
      if (!started) {
        const pin = before ? runtime.pin() : null
        if (
          reportedPending ||
          (before &&
            (!samePin(before.pin, pin) ||
              (pin === null && before.hostHasBuild !== host.hostHasBuild?.())))
        ) {
          host.changed()
        }
      }
    }
  }

  /** Whether it started an install. */
  private async installIfBehind(
    onSettled: AutomaticInstall['onSettled'],
    installIfMissing: boolean
  ): Promise<boolean> {
    const { runtime, host, pinned } = this
    const state = await host.status()
    if (!state.available || state.version === null || host.busy() || !host.enabled()) {
      return false
    }
    const firstInstall = installIfMissing && state.installedVersion === null
    if (!firstInstall) {
      if (state.source !== 'managed' || state.installedVersion === null || state.installedCurrent) {
        return false
      }
      const cooldown = runtime.autoUpdateCooldown
      if (cooldown && hasReachedAppVersion(state.installedVersion, cooldown.minimumVersion())) {
        const receipt = await stat(
          join(this.root, state.installedVersion, RUNTIME_RELEASE_RECEIPT)
        ).catch(() => null)
        const age = receipt ? Date.now() - receipt.mtimeMs : Number.POSITIVE_INFINITY
        // Allow sub-second/minor filesystem mtime skew ahead of Date.now() on freshly written receipts.
        if (age >= -60_000 && age < cooldown.intervalMs) {
          return false
        }
      }
    }
    if (pinned) {
      const pin = runtime.pin()
      if (!pin || !(await pinned.take(pin, state)) || host.busy() || !host.enabled()) {
        return false
      }
      host.install({ automatic: true, onSettled })
      return true
    }
    const last = this.lastLatest
    if (last?.version === state.version && Date.now() - last.at < LATEST_RETRY_MS) {
      return false
    }
    this.lastLatest = { version: state.version, at: Date.now() }
    host.install({ automatic: true, onSettled })
    return true
  }

  private async refreshLatest(): Promise<{ aborted: boolean; error?: unknown }> {
    const controller = new AbortController()
    const unwatch = this.host.watchEnabled?.(() => controller.abort())
    let error: unknown
    try {
      await this.runtime.refreshPin?.(controller.signal)
    } catch (caught) {
      if (!controller.signal.aborted) {
        error = caught
        console.warn(`[managed-runtime] ${this.runtime.label} latest release unknown:`, caught)
      }
    } finally {
      unwatch?.()
    }
    return { aborted: controller.signal.aborted, ...(error !== undefined ? { error } : {}) }
  }

  /** Whether clients may leave Update out: this process's check is still to run and will fetch the pin. */
  async pending(
    state: Pick<ManagedRuntimeInstallState, 'source'> & InstalledRelease
  ): Promise<boolean> {
    const pending =
      !this.checked &&
      this.host.enabled() &&
      state.source === 'managed' &&
      (await this.pinned?.firstAttemptDue(this.runtime.pin(), state)) === true
    // Read again: the check may have run while the record was read.
    this.reportedPending ||= pending && !this.checked
    return pending && !this.checked
  }

  /** Marks a run the check started, and watches the kill switch while it runs. */
  adopt(run: AutomaticRunFlags, options: { automatic?: true } | undefined, stop: () => void): void {
    if (options?.automatic) {
      run.automatic = true
      run.counted = true
      run.unwatch = this.host.watchEnabled?.(stop)
    }
  }

  /** Stops a run the check started that hasn't published its release; the user's own runs go on. */
  stop(
    run: (AutomaticRunFlags & { committed: boolean; controller: AbortController }) | null
  ): void {
    if (run?.automatic && !run.committed) {
      run.stoppedBySwitch = true
      run.controller.abort()
    }
  }

  /** The user's Update joined this run: it is theirs now, so the kill switch leaves it alone. */
  joined(run: AutomaticRunFlags, options: { automatic?: true } | undefined): void {
    if (!options?.automatic && run.automatic) {
      run.automatic = undefined
      run.unwatch?.()
      run.unwatch = undefined
    }
  }

  /** What an automatic install passes the installer. */
  installOptions(run: AutomaticRunFlags): { automaticFreeSpaceMarginBytes?: number } {
    return run.counted ? { automaticFreeSpaceMarginBytes: AUTOMATIC_FREE_SPACE_MARGIN_BYTES } : {}
  }

  failed(run: AutomaticRunFlags, error: unknown): void {
    run.failure = error
    run.finalFailure = isFinalInstallFailure(error) || undefined
  }

  /** Records how a run ended, before the outcome is published, so a status read it prompts sees it;
   *  also for a run whose outcome is never published because another install replaced it. */
  ended(
    run: AutomaticRunFlags,
    kind: ManagedRuntimeOperation['kind'],
    phase: ManagedRuntimeOperation['phase']
  ): Promise<void> {
    run.unwatch?.()
    run.unwatch = undefined
    if (!this.pinned && run.stoppedBySwitch) {
      this.lastLatest = null
    }
    const outcome: InstallOutcome = {
      kind,
      phase,
      automatic: run.counted === true,
      stoppedBySwitch: run.stoppedBySwitch === true,
      finalFailure: run.finalFailure === true
    }
    return this.pinned?.settled(this.runtime.pin(), outcome) ?? Promise.resolve()
  }

  forget(): Promise<void> {
    return this.pinned?.forget() ?? Promise.resolve()
  }

  /** A failed update says the older copy is still the one in use, so it doesn't read as broken. */
  failureText(text: string, before: InstalledRelease | null): string {
    const pin = this.runtime.pin()
    const kept = this.pinned && before && !before.installedCurrent ? before.installedVersion : null
    return pin && kept
      ? `Couldn't update to ${pin.version}, so ${kept} is still in use. ${text}`
      : text
  }
}

function samePin(left: ManagedRuntimePin | null, right: ManagedRuntimePin | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.version === right.version &&
      left.archiveBytes === right.archiveBytes &&
      runtimeReleaseId(left) === runtimeReleaseId(right))
  )
}
