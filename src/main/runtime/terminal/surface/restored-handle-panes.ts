// Send/wait on an unstarted restored pane shares main's starter, then acts on its terminal; a send wakes a slept agent first.
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { MOBILE_TERMINAL_SURFACE_TIMEOUT_MS } from '../view/terminal-surface-deadlines'
import type { RestoredPane } from '../recovery/restored-pane-start'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'

type CallerBounds = { signal?: AbortSignal; timeoutMs?: number }

export type RestoredHandlePanesHost = {
  /** Resume an Agent-slept pane in place; null when the handle names no slept agent. */
  wakeSleptAgentHandle(handle: string, bounds: CallerBounds): Promise<string> | null
  ensurePaneStarted(pane: RestoredPane): Promise<{ id: string } | null>
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  issuePtyHandle(pty: RuntimePtyWorktreeRecord): string
  hasLivePty(handle: string): boolean
  /** Throws for a stale, not-ready or structured-worker handle. */
  getLiveLeaf(handle: string): RuntimeLeafRecord
  mainShowsWorkspace(worktreeId: string): boolean
  /** Its checkout is being removed and no start of the pane is live or pending. */
  isHeldByRemoval(pane: RestoredPane): boolean
}

/** Starts the saved pane a handle names, for a caller about to write to it or wait on it. */
export class RestoredHandlePanes {
  constructor(private readonly host: RestoredHandlePanesHost) {}

  /** Return null synchronously unless main must start this saved pane or wake its slept agent; use the started terminal's handle until binding/adoption catches up. */
  start(handle: string, bounds: CallerBounds & { passive?: true } = {}): Promise<string> | null {
    const slept = this.host.wakeSleptAgentHandle(handle, bounds)
    if (slept) {
      return slept
    }
    const pane = this.paneToStart(handle)
    // A wait can join a pending start without reopening a leftover.
    if (!pane || (bounds.passive && this.host.isHeldByRemoval(pane))) {
      return null
    }
    return withinCallerBounds(this.host.ensurePaneStarted(pane), {
      ...bounds,
      startTimeoutMs: MOBILE_TERMINAL_SURFACE_TIMEOUT_MS
    }).then(
      (started) => {
        const pty = started === null ? undefined : this.host.getPty(started.id)
        if (!pty) {
          throw new Error('terminal_not_found')
        }
        return this.host.issuePtyHandle(pty)
      },
      (error: unknown) => {
        throw describeLaunchPaneRefusal(error)
      }
    )
  }

  private paneToStart(handle: string): RestoredPane | null {
    if (this.host.hasLivePty(handle)) {
      return null
    }
    let leaf
    try {
      leaf = this.host.getLiveLeaf(handle)
    } catch {
      // The caller's own path answers a stale, not-ready or structured-worker handle as before.
      return null
    }
    return !leaf.ptyId && this.host.mainShowsWorkspace(leaf.worktreeId)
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
