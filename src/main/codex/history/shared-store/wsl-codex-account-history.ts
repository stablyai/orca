import {
  runCancellableWslGuestNodeHelper,
  runWslGuestNodeHelper,
  WslGuestRunError
} from '../../../wsl/execution/wsl-guest-node-helper'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { outsideWslUserAct } from '../../../wsl/discovery/wsl-user-act-scope'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { CodexHistoryPassRequests } from './codex-history-pass-queue'
import {
  hasWslHistoryMarkers,
  historyGuestArgs,
  parseHistoryGuestOutput,
  type WslHistoryGuestDependencies,
  type WslHistoryStore
} from './wsl-codex-history-guest'
import { healWslCodexHistory } from './wsl-codex-history-heal'

export type WslCodexAccountHistoryTarget = WslHistoryStore & {
  accountHome: string
  shared: boolean
}

export type WslCodexHistoryImportTarget = WslHistoryStore & { sourceHome: string }
export type WslAccountHistoryDependencies = WslHistoryGuestDependencies

const defaultDependencies: WslAccountHistoryDependencies = {
  runHelper: runWslGuestNodeHelper,
  runCancellableHelper: runCancellableWslGuestNodeHelper,
  requireRunning: (distro) => assertWslUncPathRunning('', distro),
  hasMarkers: hasWslHistoryMarkers
}

const IMPORT_INTERVAL_MS = 10 * 60_000
const PUBLICATION_BUSY_EXIT_CODE = 75

type DistroHistoryWork = {
  target: WslHistoryStore
  passes: number
  pending: Set<string>
  recover: boolean
  allowHeal: boolean
  requested?: WslCodexHistoryImportTarget
  importing?: { target: WslCodexHistoryImportTarget; controller: AbortController }
  imported?: { sourceHome: string; at: number }
  healing?: AbortController
  passing?: AbortController
}

/** A launch's account pass takes priority. Copying and indexing stay off the launch path. */
export class WslCodexAccountHistoryLaunches {
  private readonly requests = new CodexHistoryPassRequests()
  private readonly settled = new Map<string, boolean>()
  private readonly distros = new Map<string, DistroHistoryWork>()

  constructor(private readonly dependencies: WslAccountHistoryDependencies = defaultDependencies) {}

  run(
    target: WslCodexAccountHistoryTarget,
    { forLaunch = false }: { forLaunch?: boolean } = {}
  ): Promise<void> {
    if (isHostShuttingDown()) {
      return Promise.resolve()
    }
    const work = this.getWork(target)
    const distro = target.distro.toLowerCase()
    const key = `${distro}\0${target.accountHome}`
    work.passes += 1
    work.allowHeal = true
    return this.requests
      .request({ queue: distro, home: key, shared: target.shared, forLaunch }, () =>
        this.runPass(target, key, work)
      )
      .finally(() => {
        work.passes -= 1
        this.pump(work)
      })
  }

  importSource(target: WslCodexHistoryImportTarget): void {
    if (isHostShuttingDown()) {
      return
    }
    const work = this.getWork(target)
    const importing = work.importing
    if (importing && !importing.controller.signal.aborted) {
      if (importing.target.sourceHome === target.sourceHome) {
        return
      }
      importing.controller.abort()
    }
    work.allowHeal = true
    if (
      work.imported?.sourceHome !== target.sourceHome ||
      Date.now() - work.imported.at >= IMPORT_INTERVAL_MS
    ) {
      work.requested = target
    }
    this.pump(work)
  }

  visitStore(target: WslHistoryStore): void {
    const work = this.getWork(target)
    work.allowHeal = true
    this.pump(work)
  }

  cancelImports(isCurrent?: (target: WslCodexHistoryImportTarget) => boolean): void {
    for (const work of this.distros.values()) {
      if (work.imported && !isCurrent?.({ ...work.target, sourceHome: work.imported.sourceHome })) {
        delete work.imported
      }
      if (work.requested && !isCurrent?.(work.requested)) {
        delete work.requested
      }
      if (work.importing && !isCurrent?.(work.importing.target)) {
        work.allowHeal = false
        work.importing.controller.abort()
      }
      if (!isCurrent) {
        work.healing?.abort()
        work.passing?.abort()
      }
    }
  }

  private getWork(target: WslHistoryStore): DistroHistoryWork {
    const key = target.distro.toLowerCase()
    let work = this.distros.get(key)
    if (!work) {
      work = { target, passes: 0, pending: new Set(), recover: true, allowHeal: false }
      this.distros.set(key, work)
    }
    return work
  }

  private async runPass(
    target: WslCodexAccountHistoryTarget,
    key: string,
    work: DistroHistoryWork
  ): Promise<void> {
    if (isHostShuttingDown() || this.settled.get(key) === target.shared) {
      return
    }
    this.settled.delete(key)
    work.importing?.controller.abort()
    work.healing?.abort()
    const controller = new AbortController()
    work.passing = controller
    try {
      const channel = await this.dependencies.runCancellableHelper({
        ...historyGuestArgs(
          target,
          this.dependencies,
          target.shared ? 'share' : 'unshare',
          target.accountHome
        ),
        signal: controller.signal
      })
      const stdout = await channel.result
      const output = parseHistoryGuestOutput(stdout)
      if (output?.result === (target.shared ? 'shared' : 'unshared')) {
        this.settled.set(key, target.shared)
      }
      work.recover = !output
      for (const name of output?.pending ?? []) {
        work.pending.add(name)
      }
    } catch (error) {
      work.recover = true
      // A competing migration must not leave the launch in the opposite sharing mode.
      if (
        error instanceof WslGuestRunError &&
        (error.timedOut || error.code === PUBLICATION_BUSY_EXIT_CODE)
      ) {
        throw new Error('Codex history is busy in this WSL distro. Try launching again.', {
          cause: error
        })
      }
      console.warn('[codex-account-history] WSL account history pass failed:', error)
    } finally {
      delete work.passing
    }
  }

  private pump(work: DistroHistoryWork): void {
    if (work.passes > 0 || work.importing || work.healing || isHostShuttingDown()) {
      return
    }
    outsideWslUserAct(() => {
      if (work.allowHeal && work.recover) {
        this.startHeal(work)
      } else if (work.requested) {
        this.startImport(work, work.requested)
      } else if (work.allowHeal && work.pending.size > 0) {
        this.startHeal(work)
      }
    })
  }

  private startImport(work: DistroHistoryWork, target: WslCodexHistoryImportTarget): void {
    delete work.requested
    work.allowHeal = false
    const controller = new AbortController()
    work.importing = { target, controller }
    void this.dependencies
      .runCancellableHelper({
        ...historyGuestArgs(target, this.dependencies, 'import', target.sourceHome),
        signal: controller.signal
      })
      .then(async (channel) => {
        const output = parseHistoryGuestOutput(await channel.result)
        work.recover = !output
        for (const name of output?.pending ?? []) {
          work.pending.add(name)
        }
        if (!controller.signal.aborted) {
          work.allowHeal = true
        }
        if (output?.result === 'imported' && !controller.signal.aborted) {
          work.imported = { sourceHome: target.sourceHome, at: Date.now() }
        }
      })
      .catch((error: unknown) => {
        work.recover = true
        if (!controller.signal.aborted) {
          work.allowHeal = true
          console.warn('[codex-account-history] Importing WSL Codex history failed:', error)
        }
      })
      .finally(() => {
        delete work.importing
        this.pump(work)
      })
  }

  private startHeal(work: DistroHistoryWork): void {
    work.allowHeal = false
    const controller = new AbortController()
    work.healing = controller
    void this.heal(work, controller)
      .catch((error: unknown) => {
        work.recover = true
        if (!controller.signal.aborted) {
          console.warn('[codex-account-history] Indexing WSL shared history failed:', error)
        }
      })
      .finally(() => {
        delete work.healing
        this.pump(work)
      })
  }

  private async heal(work: DistroHistoryWork, controller: AbortController): Promise<void> {
    if (work.recover) {
      const hasMarkers = await this.dependencies.hasMarkers(work.target)
      controller.signal.throwIfAborted()
      if (!hasMarkers) {
        work.pending.clear()
        work.recover = false
        return
      }
      const stdout = await this.dependencies.runHelper({
        ...historyGuestArgs(work.target, this.dependencies, 'pending'),
        signal: controller.signal
      })
      const found = parseHistoryGuestOutput(stdout)
      controller.signal.throwIfAborted()
      if (!found) {
        return
      }
      work.recover = false
      work.pending = new Set(found.pending)
    }
    const rollouts = [...work.pending]
    if (rollouts.length === 0) {
      return
    }
    const healed = await healWslCodexHistory(work.target, rollouts, this.dependencies, controller)
    if (healed) {
      work.pending.clear()
    } else {
      work.recover = true
    }
  }
}
