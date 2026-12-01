import { WslGuestProcessError } from '../../../wsl/execution/wsl-guest-node-helper'
import { isWslUserActFor } from '../../../wsl/discovery/wsl-user-act-scope'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { CodexHistoryPassRequests } from './codex-history-pass-queue'
import { openWslHistorySession } from './wsl-codex-history-guest'
import { WSL_HISTORY_BUSY, type WslHistoryStore } from './wsl-codex-history-protocol'
import {
  createWslPrivateHistoryEvidence,
  awaitPrivateHistoryProof
} from './wsl-private-codex-history'
import {
  recordPending,
  startHistoryHeal,
  startHistoryImport,
  createDistroLaunchWork,
  deferHistoryWork,
  type DistroLaunchWork,
  type LaunchSession,
  type WslCodexHistoryImportTarget
} from './wsl-codex-history-work'

export type { WslCodexHistoryImportTarget } from './wsl-codex-history-work'
export type WslHistoryLaunch = WslHistoryStore & {
  launchedHome: string
  accountHomes: readonly string[]
  shared: boolean
  sourceHome: string | null
}

const IMPORT_INTERVAL_MS = 10 * 60_000

/** The launched account takes priority. Copying and indexing stay off the launch path. */
export class WslCodexAccountHistoryLaunches {
  private readonly requests = new CodexHistoryPassRequests()
  private readonly settled = new Map<string, boolean>()
  private readonly distros = new Map<string, DistroLaunchWork>()

  constructor(
    private readonly openSession = openWslHistorySession,
    private readonly privateEvidence = createWslPrivateHistoryEvidence()
  ) {}

  async prepareLaunch(
    target: WslHistoryLaunch,
    launchSettled: Promise<void> | null
  ): Promise<void> {
    if (isHostShuttingDown()) {
      return
    }
    const distro = target.distro.toLowerCase()
    const work = this.getWork(distro, target)
    if (!launchSettled && (!work.liveSession || !target.shared)) {
      return
    }
    const homes = [...new Set(target.accountHomes)]
    const launchedManaged = homes.includes(target.launchedHome)
    const privateLaunch = launchSettled !== null && !target.shared && launchedManaged
    const verifyPrivate =
      privateLaunch && !(await this.privateEvidence.has(distro, target.launchedHome))
    const source = target.shared ? target.sourceHome : null
    if (source) {
      this.requestImport(work, { ...work.target, sourceHome: source })
    } else {
      delete work.requested
      work.importing?.controller.abort()
    }
    const hasPass = homes.some(
      (home) => this.settled.get(this.accountKey(distro, home)) !== target.shared
    )
    work.allowHeal = true
    const opened =
      work.liveSession ??
      (verifyPrivate || hasPass || work.requested || work.recover || work.pending.size > 0
        ? this.connect(work)
        : null)
    if (!opened) {
      return
    }
    if (launchSettled) {
      work.launches += 1
      void launchSettled.then(() => {
        work.launches -= 1
        this.pump(work)
      })
    }
    const foreground = launchedManaged
      ? this.queuePass(work, opened, target, target.launchedHome, true, verifyPrivate)
      : undefined
    for (const home of homes) {
      if (home !== target.launchedHome) {
        void this.queuePass(work, opened, target, home, false).catch((error: unknown) => {
          console.warn('[codex-account-history] WSL background history pass failed:', error)
        })
      }
    }
    this.pump(work)
    // Pin runtime preparation to the user act, even when the system account has no pass.
    await Promise.all([
      opened.ready.catch(() => {}),
      foreground && privateLaunch
        ? awaitPrivateHistoryProof(foreground, this.privateEvidence, target)
        : foreground
    ])
  }

  cancelImports(isCurrent?: (target: WslCodexHistoryImportTarget) => boolean): void {
    for (const work of this.distros.values()) {
      if (work.imported && !isCurrent?.({ ...work.target, sourceHome: work.imported.sourceHome })) {
        delete work.imported
      }
      if (work.requested && !isCurrent?.(work.requested)) {
        delete work.requested
        if (work.passes === 0 && !work.liveSession?.session) {
          work.liveSession?.controller.abort()
        }
      }
      if (work.importing && !isCurrent?.(work.importing.target)) {
        work.allowHeal = false
        work.importing.controller.abort()
      }
      if (!isCurrent) {
        work.liveSession?.controller.abort()
        work.healing?.abort()
      }
    }
  }

  private getWork(key: string, { distro, storeHome }: WslHistoryStore): DistroLaunchWork {
    let work = this.distros.get(key)
    let retiring: Promise<void> | undefined
    if (work && work.target.storeHome !== storeHome) {
      const opened = work.liveSession
      retiring =
        opened?.ready.then(
          (session) => session.retired,
          () => {}
        ) ?? work.retiring
      opened?.controller.abort()
      for (const account of this.settled.keys()) {
        if (account.startsWith(`${key}\0`)) {
          this.settled.delete(account)
        }
      }
      work = undefined
    }
    if (!work) {
      work = createDistroLaunchWork({ distro, storeHome }, retiring)
      this.distros.set(key, work)
    }
    return work
  }

  private connect(work: DistroLaunchWork): LaunchSession {
    const controller = new AbortController()
    const { distro } = work.target
    const requireUserLaunch = async (): Promise<void> => {
      if (isHostShuttingDown() || !isWslUserActFor(distro)) {
        throw new Error('WSL history can only open during an explicit launch')
      }
    }
    const ready = Promise.resolve(work.retiring).then(() =>
      this.openSession(distro, requireUserLaunch, controller.signal)
    )
    const opened: LaunchSession = { controller, ready }
    work.liveSession = opened
    void ready.then(
      (session) => {
        opened.session = session
        if (controller.signal.aborted) {
          session.close()
        }
        void session.closed.then(() => this.disconnect(work, opened))
        this.pump(work)
      },
      (error: unknown) => {
        this.disconnect(work, opened)
        if (!controller.signal.aborted) {
          console.warn('[codex-account-history] Opening WSL history failed:', error)
        }
      }
    )
    return opened
  }

  private disconnect(work: DistroLaunchWork, opened: LaunchSession): void {
    if (work.liveSession !== opened) {
      return
    }
    work.liveSession = null
    work.retiring = opened.session?.retired
    deferHistoryWork(work)
  }

  private requestImport(work: DistroLaunchWork, target: WslCodexHistoryImportTarget): void {
    if (work.importing && !work.importing.controller.signal.aborted) {
      if (work.importing.target.sourceHome === target.sourceHome) {
        return
      }
      work.importing.controller.abort()
    }
    if (
      work.imported?.sourceHome !== target.sourceHome ||
      Date.now() - work.imported.at >= IMPORT_INTERVAL_MS
    ) {
      work.requested = target
    }
  }

  private accountKey(distro: string, home: string): string {
    return `${distro}\0${home}`
  }

  private queuePass(
    work: DistroLaunchWork,
    opened: LaunchSession,
    target: WslHistoryLaunch,
    accountHome: string,
    forLaunch: boolean,
    verifyPrivate = false
  ): Promise<void> {
    const distro = target.distro.toLowerCase()
    const key = this.accountKey(distro, accountHome)
    work.passes += 1
    return this.requests
      .request({ queue: distro, home: key, shared: target.shared, forLaunch }, async () => {
        if (
          isHostShuttingDown() ||
          (this.settled.get(key) === target.shared &&
            (!verifyPrivate || (await this.privateEvidence.has(distro, accountHome))))
        ) {
          return
        }
        const session = await opened.ready.catch(() => null)
        if (!session || work.liveSession !== opened) {
          return
        }
        this.settled.delete(key)
        const importing = work.importing
        if (importing && !importing.controller.signal.aborted) {
          if (target.shared && target.sourceHome === importing.target.sourceHome) {
            work.requested ??= importing.target
          }
          importing.controller.abort()
        }
        work.healing?.abort()
        try {
          if (target.shared) {
            await this.privateEvidence.invalidate(distro, accountHome)
          }
          const output = await session.request(
            {
              op: 'pass',
              mode: target.shared ? 'share' : 'unshare',
              accountHome,
              storeHome: target.storeHome
            },
            { signal: opened.controller.signal }
          ).result
          if (work.liveSession !== opened || opened.controller.signal.aborted) {
            return
          }
          if (output.result === (target.shared ? 'shared' : 'unshared')) {
            if (verifyPrivate) {
              await this.privateEvidence.record(distro, accountHome)
            }
            this.settled.set(key, target.shared)
          }
          recordPending(work, output)
        } catch (error) {
          work.recover = true
          if (
            error instanceof WslGuestProcessError &&
            (error.timedOut || error.code === WSL_HISTORY_BUSY)
          ) {
            throw new Error('Codex history is busy in this WSL distro. Try launching again.', {
              cause: error
            })
          }
          console.warn('[codex-account-history] WSL account history pass failed:', error)
        }
      })
      .finally(() => {
        work.passes -= 1
        this.pump(work)
      })
  }

  private pump(work: DistroLaunchWork): void {
    const opened = work.liveSession
    const session = opened?.session
    if (
      !opened ||
      !session ||
      work.passes > 0 ||
      work.launches > 0 ||
      work.importing ||
      work.healing ||
      isHostShuttingDown()
    ) {
      return
    }
    if (work.allowHeal && work.recover) {
      startHistoryHeal(work, session, () => this.pump(work))
    } else if (work.requested) {
      startHistoryImport(work, session, work.requested, () => this.pump(work))
    } else if (work.allowHeal && work.pending.size > 0) {
      startHistoryHeal(work, session, () => this.pump(work))
    } else {
      // Durable markers remain when this launch cannot finish healing.
      work.liveSession = null
      work.retiring = session.retired
      work.pending.clear()
      session.close()
    }
  }
}
