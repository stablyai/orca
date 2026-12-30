import type { RuntimeTerminalShow } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import type { IpcPtyTransportOptions } from '../../pty-transport-types'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { PaneOpenings } from '../attachment/pane-openings'
import { isRecoverablePaneBindingError } from '../attachment/remote-terminal-errors'
import {
  hostRecordedExitCode,
  hostRecordsTerminalExit,
  sameWhenBothKnown
} from '../attachment/remote-terminal-host-exit-record'
import {
  watchHostRebindAfterExit,
  type HostRebindAfterExitWatch
} from '../attachment/remote-terminal-host-rebind-after-exit'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { HostPaneLookup } from '../lookup/host-pane-lookup'
import type { RetiredHostSurface } from '../lookup/host-pane-surfaces'
import { REMOTE_RUNTIME_RECOVERY_DELAYS_MS } from './remote-runtime-pty-recovery-limits'

type CheckedPane = { environmentId: string } & Pick<
  IpcPtyTransportOptions,
  'worktreeId' | 'tabId' | 'leafId' | 'onPtySpawn' | 'onHostReboundExitedPty'
>

/** Asks the host whether the pane's terminal really exited. Only then does the pane end, and it keeps watching for the terminal the host may start in its place. */
export class HostExitCheck {
  private stopRebindWatch: (() => void) | null = null
  private askedHandle: string | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly pane: CheckedPane,
    private readonly bound: Pick<
      BoundTerminal,
      'handle' | 'ptyId' | 'incarnationId' | 'ended' | 'destroyed' | 'bind' | 'namePty'
    >,
    private readonly openings: Pick<PaneOpenings, 'epoch' | 'isCurrent'>,
    private readonly hostCalls: Pick<PaneHostCalls, 'callForRecovery'>,
    private readonly lookup: Pick<HostPaneLookup, 'stillHolds'>,
    private readonly retire: (exitCode: number | undefined) => void
  ) {}

  // Ends the pane under endedHandle once the host still confirms the retirement; the watch starts first so a replacement published meanwhile revives it.
  async endIfStillRetired(
    retired: RetiredHostSurface,
    endedHandle: string,
    announceSpawn: boolean,
    isCurrent: () => boolean
  ): Promise<boolean> {
    const rebindWatch = this.startRebindWatch({ surfaceRetired: true })
    const [exited, stillRetired] = await Promise.all([
      this.hostCalls
        .callForRecovery('terminal.show', {
          terminal: retired.retiredHandle
        })
        .then(
          ({ terminal }) => (hostRecordsTerminalExit(terminal) ? terminal : undefined),
          () => undefined
        ),
      this.lookup.stillHolds(retired.retiredHandle, retired).catch(() => false)
    ])
    if (!stillRetired || !isCurrent() || this.bound.ended) {
      rebindWatch?.dispose()
      return false
    }
    this.bound.bind(endedHandle)
    if (announceSpawn) {
      this.pane.onPtySpawn?.(this.bound.ptyId)
    }
    this.retireWatchingForRebind(
      rebindWatch,
      hostRecordedExitCode(exited),
      retired.retiredHandle,
      retired.incarnationId ?? exited?.incarnationId ?? null
    )
    return true
  }

  // Only host-recorded exit settles restored panes; stale or PTY-less refusal proves no death and must preserve recovery (#31539).
  retireIfExited(targetHandle: string, exitedPtyId: string | null, attempt = 0): void {
    if (this.askedHandle === targetHandle) {
      return
    }
    clearTimeout(this.retryTimer)
    this.askedHandle = targetHandle
    const probeLifecycle = this.openings.epoch
    const stillAsks = (): boolean =>
      !this.bound.destroyed &&
      !this.bound.ended &&
      this.openings.isCurrent(probeLifecycle) &&
      this.bound.handle === targetHandle
    // Why: an exit ends the pane only while it is still the pane's process, even under one handle.
    const stillHolds = (exited: RuntimeTerminalShow): boolean =>
      stillAsks() && sameWhenBothKnown(this.bound.incarnationId, exited.incarnationId)
    let rebindWatch = this.startRebindWatch()
    void (async () => {
      const { terminal } = await this.hostCalls.callForRecovery('terminal.show', {
        terminal: targetHandle
      })
      if (!terminal || !hostRecordsTerminalExit(terminal) || !stillHolds(terminal)) {
        return
      }
      if (!(await this.lookup.stillHolds(targetHandle, terminal)) || !stillHolds(terminal)) {
        return
      }
      this.bound.namePty(this.bound.ptyId ?? exitedPtyId)
      const watch = rebindWatch
      rebindWatch = null
      this.retireWatchingForRebind(
        watch,
        hostRecordedExitCode(terminal),
        targetHandle,
        terminal.incarnationId ?? this.bound.incarnationId
      )
    })()
      .catch((error) => {
        const delayMs = REMOTE_RUNTIME_RECOVERY_DELAYS_MS[attempt]
        if (delayMs === undefined || !stillAsks() || !isRecoverablePaneBindingError(error)) {
          return
        }
        // Why: lost contact proves nothing, and a pane waiting for a replacement never asks again by itself.
        this.retryTimer = setTimeout(() => {
          if (stillAsks()) {
            this.retireIfExited(targetHandle, exitedPtyId, attempt + 1)
          }
        }, delayMs)
      })
      .finally(() => {
        rebindWatch?.dispose()
        if (this.askedHandle === targetHandle) {
          this.askedHandle = null
        }
      })
  }

  /** The pane has another terminal, or is leaving: a new one in the old place no longer concerns it. */
  stopWatching(): void {
    this.stopRebindWatch?.()
    this.stopRebindWatch = null
  }

  // Why: the watch started before the exit probe, so a replacement published meanwhile still revives the pane.
  private retireWatchingForRebind(
    watch: HostRebindAfterExitWatch | null,
    exitCode: number | undefined,
    exitedHandle: string,
    exitedIncarnationId: string | null
  ): void {
    this.retire(exitCode)
    if (watch && !this.bound.destroyed) {
      this.stopRebindWatch = watch.dispose
      watch.arm(exitedHandle, exitedIncarnationId)
    } else {
      watch?.dispose()
    }
  }

  // Why: a restart's new process can land just after the probe read the old one's exit (#31968).
  private startRebindWatch(
    options: { surfaceRetired?: boolean } = {}
  ): HostRebindAfterExitWatch | null {
    const { environmentId, worktreeId, tabId, leafId, onHostReboundExitedPty } = this.pane
    if (this.bound.destroyed || !onHostReboundExitedPty || !worktreeId || !tabId || !leafId) {
      return null
    }
    if (!isWebTerminalSurfaceTabId(tabId)) {
      return null
    }
    const watchLifecycle = this.openings.epoch
    return watchHostRebindAfterExit(
      { environmentId, worktreeId, hostTabId: toHostSessionTabId(tabId), leafId },
      (nextHandle) => {
        this.stopRebindWatch = null
        if (!this.bound.destroyed && this.bound.ended && this.openings.isCurrent(watchLifecycle)) {
          onHostReboundExitedPty(toRemoteRuntimePtyId(nextHandle, environmentId))
        }
      },
      options
    )
  }
}
