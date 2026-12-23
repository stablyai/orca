// Send/wait on an unstarted restored pane shares main's starter, then acts on its terminal; a send wakes a slept agent first.
import { OrcaRuntimeWithGetTerminalInteractiveWait } from '../wait/terminal-interactive-wait'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { startedMainTerminalSurfaces } from './main-terminal-surfaces'
import { MOBILE_TERMINAL_SURFACE_TIMEOUT_MS } from '../view/terminal-surface-deadlines'
import type { RestoredPane } from '../recovery/restored-pane-start'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'

export abstract class OrcaRuntimeWithRestoredHandlePaneStart extends OrcaRuntimeWithGetTerminalInteractiveWait {
  /** Resume an Agent-slept pane in place; null when the handle names no slept agent. */
  abstract wakeSleptAgentHandle(
    handle: string,
    bounds: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<string> | null

  /** Return null synchronously unless main must start this saved pane or wake its slept agent; use the started terminal's handle until binding/adoption catches up. */
  startRestoredHandlePane(
    handle: string,
    bounds: { signal?: AbortSignal; timeoutMs?: number; passive?: true } = {}
  ): Promise<string> | null {
    const slept = this.wakeSleptAgentHandle(handle, bounds)
    if (slept) {
      return slept
    }
    const pane = this.restoredPaneToStart(handle)
    // A wait can join a pending start without reopening a leftover.
    if (
      !pane ||
      (bounds.passive &&
        this.isRemovingTabWorkspace(pane.worktreeId, pane.tabId) &&
        !this.paneStarter().hasLiveOrPendingStart(
          pane.worktreeId,
          makePaneKey(pane.tabId, pane.leafId)
        ))
    ) {
      return null
    }
    return withinCallerBounds(this.ensureRestoredPaneStarted(pane), {
      ...bounds,
      startTimeoutMs: MOBILE_TERMINAL_SURFACE_TIMEOUT_MS
    }).then(
      (started) => {
        const pty = started === null ? undefined : this.ptysById.get(started.id)
        if (!pty) {
          throw new Error('terminal_not_found')
        }
        return this.issuePtyHandle(pty)
      },
      (error: unknown) => {
        throw describeLaunchPaneRefusal(error)
      }
    )
  }

  private restoredPaneToStart(handle: string): RestoredPane | null {
    if (this.getLivePtyForHandle(handle)) {
      return null
    }
    let leaf
    try {
      leaf = this.getLiveLeafForHandle(handle).leaf
    } catch {
      // The caller's own path answers a stale, not-ready or structured-worker handle as before.
      return null
    }
    return !leaf.ptyId && startedMainTerminalSurfaces(this)?.ownsWorkspace(leaf.worktreeId)
      ? { worktreeId: leaf.worktreeId, tabId: leaf.tabId, leafId: leaf.leafId }
      : null
  }
}

/** A handle caller sees no launch notice, so it reads the reason instead of the window's refusal code. */
function describeLaunchPaneRefusal(error: unknown): unknown {
  return error instanceof Error && error.message === AGENT_LAUNCH_PANE_REFUSED_CODE
    ? new Error(
        "This pane's agent launch failed, so it has no terminal. Restart the pane in Orca to start it."
      )
    : error
}

/** Bound this caller by abort/deadline/start cap; the shared start continues for other callers. */
function withinCallerBounds<T>(
  start: Promise<T>,
  {
    signal,
    timeoutMs,
    startTimeoutMs
  }: { signal?: AbortSignal; timeoutMs?: number; startTimeoutMs: number }
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new Error('request_aborted'))
  }
  const callerFirst = !!timeoutMs && timeoutMs > 0 && timeoutMs <= startTimeoutMs
  return new Promise<T>((resolve, reject) => {
    const settle = (finish: () => void): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      finish()
    }
    const abort = (): void => settle(() => reject(new Error('request_aborted')))
    const timer = setTimeout(
      () => settle(() => reject(new Error(callerFirst ? 'timeout' : 'runtime_timeout'))),
      callerFirst ? timeoutMs : startTimeoutMs
    )
    signal?.addEventListener('abort', abort, { once: true })
    start.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) => settle(() => reject(error))
    )
  })
}
