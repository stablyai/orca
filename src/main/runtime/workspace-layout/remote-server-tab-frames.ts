import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { isPlainRecord } from '#shared/validation/plain-record'

type ChangeListener = (environmentId: string, worktreeId: string | null) => void

function isTabsResult(value: unknown): value is RuntimeMobileSessionTabsResult {
  return isPlainRecord(value) && typeof value.worktree === 'string' && Array.isArray(value.tabs)
}

/** The last session tab frames of `layout.remoteClient.v1` servers, in memory only: their layout
 *  does not say which agent a terminal runs. */
export class RemoteServerTabFrames {
  private readonly byEnvironment = new Map<string, Map<string, RuntimeMobileSessionTabsResult>>()
  private readonly listeners = new Set<ChangeListener>()

  onChanged(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  get(environmentId: string, worktreeId: string): RuntimeMobileSessionTabsResult | undefined {
    return this.byEnvironment.get(environmentId)?.get(worktreeId)
  }

  record(environmentId: string, method: string, response: RuntimeRpcResponse<unknown>): void {
    if (method !== 'session.tabs.subscribeAll' || !response.ok || !isPlainRecord(response.result)) {
      return
    }
    const frame = response.result
    if (frame.type === 'snapshots' && Array.isArray(frame.snapshots)) {
      const snapshots = frame.snapshots.filter(isTabsResult)
      this.byEnvironment.set(
        environmentId,
        new Map(snapshots.map((snapshot) => [snapshot.worktree, snapshot]))
      )
      this.changed(environmentId, null)
    } else if (frame.type === 'updated' && isTabsResult(frame)) {
      const frames = this.byEnvironment.get(environmentId) ?? new Map()
      this.byEnvironment.set(environmentId, frames)
      if ('removed' in frame && frame.removed) {
        frames.delete(frame.worktree)
      } else {
        frames.set(frame.worktree, frame)
      }
      this.changed(environmentId, frame.worktree)
    }
  }

  forget(environmentId: string): void {
    if (this.byEnvironment.delete(environmentId)) {
      this.changed(environmentId, null)
    }
  }

  private changed(environmentId: string, worktreeId: string | null): void {
    for (const listener of this.listeners) {
      listener(environmentId, worktreeId)
    }
  }
}
