import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { runtimeTerminalErrorMessage } from '@/runtime/hosted-terminals/streams/runtime-terminal-error-message'
import type { BoundTerminal } from '../attachment/bound-terminal'
import { isHostRefusalError } from '../attachment/remote-terminal-errors'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { UserWake } from '../host/user-wake'
import type { UnconfirmedSends } from '../input/unconfirmed-sends'
import type {
  HostHandleReplacement,
  HostHandleReplacementPolicy
} from '../recovery/host-handle-replacement'
import type { RemoteRuntimePtyRecoveryState } from '../recovery/remote-runtime-pty-recovery-state'
import type { HostPaneLookup } from './host-pane-lookup'
import { hostPaneSurfaces, retiredHostSurface } from './host-pane-surfaces'
import { PANE_POLL_MAX_MS, PANE_POLL_MS, PANE_WAIT_TIMEOUT_MS, type FoundPane } from './pane-wait'

/** A pane that mirrors a host tab lost its stream: waits until the host names the terminal to reconnect to. */
export class PaneWaitOnReconnect {
  constructor(
    private readonly lookup: HostPaneLookup,
    private readonly hostCalls: Pick<PaneHostCalls, 'callForRecovery'>,
    private readonly bound: Pick<BoundTerminal, 'destroyed' | 'connected' | 'handle'>,
    private readonly recovery: Pick<RemoteRuntimePtyRecoveryState, 'isCurrent'>,
    private readonly userWake: Pick<UserWake, 'isRequested' | 'noteActivation'>,
    private readonly handleReplacement: Pick<HostHandleReplacement, 'effective'>,
    private readonly unconfirmedSends: Pick<UnconfirmedSends, 'isWaitingOn'>
  ) {}

  /** Why the policy is asked for after each answer: an error that arrives meanwhile can make it stricter. */
  async find(
    hostTabId: string,
    previousHandle: string,
    replacementPolicy: HostHandleReplacementPolicy,
    recoveryEpoch: number
  ): Promise<FoundPane> {
    const { worktreeId, leafId } = this.lookup
    if (!worktreeId) {
      return { kind: 'gone' }
    }
    const startedAt = Date.now()
    let pollMs = PANE_POLL_MS
    // Why: list-only polling cannot recreate a host PTY lost across desktop generations.
    let nextRequest: 'activate' | 'list' = 'activate'
    let lastRequestError: unknown = null
    let lastReadyHandle: string | null = null
    const finishBoundedWait = (): FoundPane => {
      const effectivePolicy = this.handleReplacement.effective(previousHandle, replacementPolicy)
      if (effectivePolicy === 'prefer-replacement' && lastReadyHandle) {
        return { kind: 'ready', handle: lastReadyHandle }
      }
      if (lastRequestError) {
        console.warn(
          '[remote-runtime-pty] host session recovery request failed during reconnect:',
          runtimeTerminalErrorMessage(lastRequestError)
        )
      }
      // Why: a bounded wait without removal evidence is unknown liveness; keep the pane for a later snapshot to reattach.
      return { kind: 'unknown' }
    }
    while (
      !this.bound.destroyed &&
      this.bound.connected &&
      this.bound.handle === previousHandle &&
      this.recovery.isCurrent(recoveryEpoch)
    ) {
      const requestRemainingMs = PANE_WAIT_TIMEOUT_MS - (Date.now() - startedAt)
      if (requestRemainingMs <= 0) {
        return finishBoundedWait()
      }
      const request = nextRequest
      if (request === 'activate') {
        this.userWake.noteActivation()
      }
      try {
        const listed =
          request === 'list'
            ? (
                await this.lookup.listTabs(
                  worktreeId,
                  this.hostCalls.callForRecovery,
                  requestRemainingMs
                )
              ).snapshot
            : // Reconnect is machinery: only the user's wake (a reveal or key) wakes a slept pane.
              await this.lookup.activateTab(
                worktreeId,
                hostTabId,
                this.userWake.isRequested ? 'user' : 'automatic',
                this.hostCalls.callForRecovery,
                requestRemainingMs
              )
        lastRequestError = null
        const nextHandle = this.lookup.readyHandle(
          listed,
          hostTabId,
          // Why: the pane may show another terminal by now; a late answer must not give that one a wrong incarnation.
          (handle) => [null, previousHandle, handle].includes(this.bound.handle)
        )
        if (nextHandle) {
          lastReadyHandle = nextHandle
        }
        const effectivePolicy = this.handleReplacement.effective(previousHandle, replacementPolicy)
        if (nextHandle && (effectivePolicy === 'reuse' || nextHandle !== previousHandle)) {
          return { kind: 'ready', handle: nextHandle }
        }
        // A ready ended handle may still own a live PTY; same-handle recovery avoids a 15s replacement wait on every switch (#27178).
        if (
          nextHandle === previousHandle &&
          effectivePolicy === 'prefer-replacement' &&
          !this.unconfirmedSends.isWaitingOn(previousHandle)
        ) {
          return { kind: 'ready', handle: nextHandle }
        }
        if (request === 'list') {
          const retired = retiredHostSurface(listed, hostTabId, leafId, previousHandle)
          if (retired) {
            return { kind: 'retired', surface: retired }
          }
          if (hostPaneSurfaces(listed, hostTabId, leafId).length > 0) {
            if (!nextHandle) {
              // Why: the surface is published but unmaterialized, and only activation can mint its PTY.
              nextRequest = 'activate'
            }
          } else if (hostSnapshotAffirmsWorktreeContents(listed)) {
            return { kind: 'gone' }
          }
          // Why: an unpublished frame from a relaunched host is unknown liveness, so keep asking.
        } else {
          // Why: an activation response can race host publication, so inventory — not this snapshot — decides what exists.
          nextRequest = 'list'
        }
      } catch (error) {
        // Why: the inventory can race the reconnect that invalidated the handle; unknown liveness must not retire the pane.
        if (isHostRefusalError(error)) {
          throw error
        }
        lastRequestError = error
        if (request === 'activate') {
          // Why: no activation failure is absence proof, whether the surface is missing or the host predates the method.
          nextRequest = 'list'
        }
      }
      const remainingMs = PANE_WAIT_TIMEOUT_MS - (Date.now() - startedAt)
      if (remainingMs <= 0) {
        return finishBoundedWait()
      }
      // Why: a stale response can precede its replacement; bounded backoff avoids retrying the stale handle in a hot loop.
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remainingMs)))
      pollMs = Math.min(pollMs * 2, PANE_POLL_MAX_MS)
    }
    return { kind: 'unknown' }
  }
}
