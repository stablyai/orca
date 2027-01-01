import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isMissingHostSurfaceError,
  isRecoverablePaneBindingError
} from '../attachment/remote-terminal-errors'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { RemoteRuntimePtyRecoveryState } from '../recovery/remote-runtime-pty-recovery-state'
import type { HostPaneLookup } from './host-pane-lookup'
import { hostPaneSurfaces, hostTabSurfaces, retiredHostSurface } from './host-pane-surfaces'
import { PANE_POLL_MAX_MS, PANE_POLL_MS, PANE_WAIT_TIMEOUT_MS, type FoundPane } from './pane-wait'

type FoundOnOpen =
  | Exclude<FoundPane, { kind: 'unknown' }>
  /** `ranOut`: the wait took its full time, so the same open is worth repeating later. */
  | { kind: 'unknown'; ranOut: boolean }

/** A pane that mirrors a host tab is being opened: waits until the host has its terminal ready. */
export class PaneWaitOnOpen {
  private settleRetry: ((retry: boolean) => void) | null = null

  constructor(
    private readonly lookup: HostPaneLookup,
    private readonly hostCalls: Pick<PaneHostCalls, 'call'>,
    private readonly recovery: Pick<
      RemoteRuntimePtyRecoveryState,
      'isActive' | 'currentEpoch' | 'isCurrent' | 'begin' | 'schedule' | 'discardPendingRetry'
    >
  ) {}

  /** Keeps asking through lost connections, for as long as the recovery lasts. */
  async find(hostTabId: string, isCurrent: () => boolean): Promise<FoundOnOpen> {
    let recoveryEpoch = this.recovery.isActive ? this.recovery.currentEpoch : undefined
    while (isCurrent()) {
      try {
        const found = await this.findOnce(hostTabId, isCurrent)
        if (!isCurrent()) {
          break
        }
        if (found.kind === 'unknown') {
          return { kind: 'unknown', ranOut: true }
        }
        if (recoveryEpoch !== undefined && !this.recovery.isCurrent(recoveryEpoch)) {
          break
        }
        return found
      } catch (error) {
        if (!isRecoverablePaneBindingError(error) || !isCurrent()) {
          throw error
        }
        if (recoveryEpoch !== undefined && !this.recovery.isCurrent(recoveryEpoch)) {
          break
        }
        recoveryEpoch ??= this.recovery.begin()
        if (!(await this.waitToRetry(recoveryEpoch)) || !isCurrent()) {
          break
        }
      }
    }
    return { kind: 'unknown', ranOut: false }
  }

  /** The recovery is over or cut off, so a wait for its next attempt must end now. */
  giveUp(): void {
    this.settleRetry?.(false)
  }

  private async findOnce(hostTabId: string, isCurrent: () => boolean): Promise<FoundPane> {
    const { worktreeId, leafId } = this.lookup
    if (!worktreeId) {
      return { kind: 'unknown' }
    }
    let activated: RuntimeMobileSessionTabsResult | undefined
    try {
      // Why: this runs when the pane itself is opened/attached — the user's wake gesture.
      activated = await this.lookup.activateTab(worktreeId, hostTabId, 'user', this.hostCalls.call)
    } catch (error) {
      // Activation cannot distinguish pre-hydration from true absence; only scoped inventory may prove removal (#21852).
      if (!isMissingHostSurfaceError(error)) {
        throw error
      }
    }
    const immediate = activated ? this.lookup.readyHandle(activated, hostTabId) : undefined
    if (immediate) {
      return { kind: 'ready', handle: immediate }
    }

    const startedAt = Date.now()
    let pollMs = PANE_POLL_MS
    let nextRequest: 'activate' | 'list' = 'list'
    let activationOutcomeUnknown = false
    let siblingOnlyAbsenceSeen = false
    while (isCurrent()) {
      const remainingMs = PANE_WAIT_TIMEOUT_MS - (Date.now() - startedAt)
      if (remainingMs <= 0) {
        return { kind: 'unknown' }
      }
      // Why: host mirrors can publish before their PTY handle is ready, but a stuck pending surface must not poll forever.
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remainingMs)))
      pollMs = Math.min(pollMs * 2, PANE_POLL_MAX_MS)
      // Why: an RPC left on its own 15s default would stretch this bounded wait to ~30s before the pane reports any terminal state.
      const requestRemainingMs = PANE_WAIT_TIMEOUT_MS - (Date.now() - startedAt)
      if (requestRemainingMs <= 0 || !isCurrent()) {
        return { kind: 'unknown' }
      }
      const request = nextRequest
      let snapshot: RuntimeMobileSessionTabsResult
      try {
        snapshot =
          request === 'list'
            ? (await this.lookup.listTabs(worktreeId, this.hostCalls.call, requestRemainingMs))
                .snapshot
            : await this.lookup.activateTab(
                worktreeId,
                hostTabId,
                'user',
                this.hostCalls.call,
                requestRemainingMs
              )
      } catch (error) {
        if (request === 'list') {
          throw error
        }
        // Activation failure proves no absence, including old-method errors; ambiguous activation may already have spawned and cannot be repeated blindly.
        activationOutcomeUnknown = true
        nextRequest = 'list'
        continue
      }
      const handle = this.lookup.readyHandle(snapshot, hostTabId)
      if (handle) {
        return { kind: 'ready', handle }
      }
      if (request === 'activate') {
        // Why: an activation response can race host publication, so inventory — not this snapshot — decides what exists.
        nextRequest = 'list'
        continue
      }
      const retired = retiredHostSurface(snapshot, hostTabId, leafId)
      if (retired) {
        return { kind: 'retired', surface: retired }
      }
      if (hostPaneSurfaces(snapshot, hostTabId, leafId).length === 0) {
        const siblingStillExists = hostTabSurfaces(snapshot, hostTabId).length > 0
        if (siblingStillExists) {
          // One listing can predate this leaf's split, so only a second one proves it closed (#20917).
          if (siblingOnlyAbsenceSeen) {
            return { kind: 'gone' }
          }
          siblingOnlyAbsenceSeen = true
        }
        // Missing tab surfaces during republish remain unknown and use bounded polling.
        nextRequest = 'list'
        continue
      }
      siblingOnlyAbsenceSeen = false
      // Why: a host relaunch republishes the surface unmaterialized, and only activation can mint its PTY — list-only polling waits forever.
      nextRequest = activationOutcomeUnknown ? 'list' : 'activate'
    }
    return { kind: 'unknown' }
  }

  private waitToRetry(recoveryEpoch: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false
      const settle = (retry: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        if (this.settleRetry === settle) {
          this.settleRetry = null
        }
        // Why: this wait is single-shot, so replaying it after the cutoff would strand the pane in 'recovering' with no RPC in flight.
        this.recovery.discardPendingRetry(scheduledRetry)
        resolve(retry)
      }
      const scheduledRetry = (): void => {
        settle(true)
      }
      this.settleRetry?.(false)
      this.settleRetry = settle
      if (!this.recovery.schedule(recoveryEpoch, scheduledRetry)) {
        settle(false)
      }
    })
  }
}
