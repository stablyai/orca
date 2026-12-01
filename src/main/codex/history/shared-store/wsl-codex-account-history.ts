import { WslGuestProcessError } from '../../../wsl/execution/wsl-guest-node-helper'
import { isWslUserActFor } from '../../../wsl/discovery/wsl-user-act-scope'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { CodexHistoryPassRequests } from './codex-history-pass-queue'
import { openWslHistorySession, type WslHistoryGuestSession } from './wsl-codex-history-guest'
import {
  WSL_HISTORY_BUSY,
  type WslHistoryResult,
  type WslHistoryStore
} from './wsl-codex-history-protocol'
import { healWslCodexHistory } from './wsl-codex-history-heal'

export type WslCodexHistoryImportTarget = WslHistoryStore & { sourceHome: string }
export type WslHistoryLaunch = WslHistoryStore & {
  launchedHome: string
  accountHomes: readonly string[]
  shared: boolean
  sourceHome: string | null
}

const IMPORT_INTERVAL_MS = 10 * 60_000

type LaunchSession = {
  controller: AbortController
  ready: Promise<WslHistoryGuestSession>
  session?: WslHistoryGuestSession
}

type DistroHistoryWork = {
  target: WslHistoryStore
  liveSession: LaunchSession | null
  retiring?: Promise<void>
  passes: number
  pending: Set<string>
  recover: boolean
  allowHeal: boolean
  requested?: WslCodexHistoryImportTarget
  importing?: { target: WslCodexHistoryImportTarget; controller: AbortController }
  imported?: { sourceHome: string; at: number }
  healing?: AbortController
}

/** The launched account takes priority. Copying and indexing stay off the launch path. */
export class WslCodexAccountHistoryLaunches {
  private readonly requests = new CodexHistoryPassRequests()
  private readonly settled = new Map<string, boolean>()
  private readonly distros = new Map<string, DistroHistoryWork>()

  constructor(private readonly openSession = openWslHistorySession) {}

  async prepareLaunch(target: WslHistoryLaunch, explicit: boolean): Promise<void> {
    if (isHostShuttingDown()) {
      return
    }
    const distro = target.distro.toLowerCase()
    const work = this.getWork(distro, target)
    if (!work.liveSession && !explicit) {
      return
    }
    const homes = [...new Set(target.accountHomes)]
    const source = target.shared ? target.sourceHome : null
    if (source) {
      this.requestImport(work, { ...work.target, sourceHome: source })
    }
    const hasPass = homes.some(
      (home) => this.settled.get(this.accountKey(distro, home)) !== target.shared
    )
    work.allowHeal = true
    const opened =
      work.liveSession ??
      (hasPass || work.requested || work.recover || work.pending.size > 0
        ? this.connect(work)
        : null)
    if (!opened) {
      return
    }
    const foreground = homes.includes(target.launchedHome)
      ? this.queuePass(work, opened, target, target.launchedHome, true)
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
    await Promise.all([opened.ready.catch(() => {}), foreground])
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

  private getWork(key: string, { distro, storeHome }: WslHistoryStore): DistroHistoryWork {
    let work = this.distros.get(key)
    if (!work) {
      work = {
        target: { distro, storeHome },
        liveSession: null,
        passes: 0,
        pending: new Set(),
        recover: true,
        allowHeal: false
      }
      this.distros.set(key, work)
    }
    return work
  }

  private connect(work: DistroHistoryWork): LaunchSession {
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

  private disconnect(work: DistroHistoryWork, opened: LaunchSession): void {
    if (work.liveSession !== opened) {
      return
    }
    work.liveSession = null
    work.retiring = opened.session?.retired
    this.defer(work)
  }

  private defer(work: DistroHistoryWork): void {
    work.recover = true
    work.allowHeal = false
    work.pending.clear()
    delete work.requested
    work.importing?.controller.abort()
    work.healing?.abort()
  }

  private requestImport(work: DistroHistoryWork, target: WslCodexHistoryImportTarget): void {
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
    work: DistroHistoryWork,
    opened: LaunchSession,
    target: WslHistoryLaunch,
    accountHome: string,
    forLaunch: boolean
  ): Promise<void> {
    const distro = target.distro.toLowerCase()
    const key = this.accountKey(distro, accountHome)
    work.passes += 1
    return this.requests
      .request({ queue: distro, home: key, shared: target.shared, forLaunch }, async () => {
        if (isHostShuttingDown() || this.settled.get(key) === target.shared) {
          return
        }
        const session = await opened.ready.catch(() => null)
        if (!session || work.liveSession !== opened) {
          return
        }
        this.settled.delete(key)
        const importing = work.importing
        if (importing && !importing.controller.signal.aborted) {
          work.requested ??= importing.target
          importing.controller.abort()
        }
        work.healing?.abort()
        try {
          const output = await session.request(
            {
              op: 'pass',
              mode: target.shared ? 'share' : 'unshare',
              accountHome,
              storeHome: target.storeHome
            },
            { signal: opened.controller.signal }
          ).result
          if (output.result === (target.shared ? 'shared' : 'unshared')) {
            this.settled.set(key, target.shared)
          }
          this.recordPending(work, output)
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

  private pump(work: DistroHistoryWork): void {
    const opened = work.liveSession
    const session = opened?.session
    if (
      !opened ||
      !session ||
      work.passes > 0 ||
      work.importing ||
      work.healing ||
      isHostShuttingDown()
    ) {
      return
    }
    if (work.allowHeal && work.recover) {
      this.startHeal(work, session)
    } else if (work.requested) {
      this.startImport(work, session, work.requested)
    } else if (work.allowHeal && work.pending.size > 0) {
      this.startHeal(work, session)
    } else {
      // Durable markers remain when this launch cannot finish healing.
      work.liveSession = null
      work.retiring = session.retired
      work.pending.clear()
      session.close()
    }
  }

  private recordPending(work: DistroHistoryWork, output: WslHistoryResult): void {
    work.recover = output.pendingIncomplete === true
    for (const name of output.pending ?? []) {
      work.pending.add(name)
    }
  }

  private startImport(
    work: DistroHistoryWork,
    session: WslHistoryGuestSession,
    target: WslCodexHistoryImportTarget
  ): void {
    delete work.requested
    work.allowHeal = false
    const controller = new AbortController()
    work.importing = { target, controller }
    void session
      .request(
        { op: 'import', sourceHome: target.sourceHome, storeHome: target.storeHome },
        { signal: controller.signal }
      )
      .result.then((output) => {
        if (!controller.signal.aborted) {
          this.recordPending(work, output)
          work.allowHeal = true
          if (output.result === 'imported') {
            work.imported = { sourceHome: target.sourceHome, at: Date.now() }
          }
        } else {
          work.recover = true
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

  private startHeal(work: DistroHistoryWork, session: WslHistoryGuestSession): void {
    work.allowHeal = false
    const controller = new AbortController()
    work.healing = controller
    void this.heal(work, session, controller.signal)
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

  private async heal(
    work: DistroHistoryWork,
    session: WslHistoryGuestSession,
    signal: AbortSignal
  ): Promise<void> {
    if (work.recover) {
      const found = await session.request(
        { op: 'has-markers', storeHome: work.target.storeHome },
        { signal }
      ).result
      signal.throwIfAborted()
      work.pending = new Set(found.pending ?? [])
      work.recover = found.pendingIncomplete === true
    }
    if (work.pending.size > 0) {
      const healed = await healWslCodexHistory(
        work.target.storeHome,
        [...work.pending],
        session,
        signal
      )
      work.recover ||= !healed
      work.pending.clear()
    }
  }
}
