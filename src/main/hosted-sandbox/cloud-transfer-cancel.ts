// Cancel for "Move to this computer": a prepare can be stopped while it packs or downloads, and
// refuses once the branch import begins (from there the move goes on). Also the "busy" refusal.
import type { CloudTransferResult } from '../../shared/hosted-sandbox/cloud-transfer-api'

/** An apply for this transfer is already running (finish and "Apply changes again" share it). */
export const busy = <T>(): CloudTransferResult<T> => ({
  ok: false,
  code: 'busy',
  message: 'Changes from this move are already being applied.'
})

export function createCloudTransferCancels(): {
  begin: (workspaceId: string) => AbortSignal
  /** Throws if cancelled; past this point Cancel is refused. */
  commit: (workspaceId: string, signal: AbortSignal) => void
  end: (workspaceId: string, signal: AbortSignal) => void
  /** True when honoured (or nothing to stop yet: the window stops it); false once importing. */
  cancel: (workspaceId: string) => boolean
} {
  const cancellable = new Map<string, AbortController>()
  const importing = new Set<string>()
  return {
    begin: (workspaceId) => {
      const controller = new AbortController()
      cancellable.set(workspaceId, controller)
      return controller.signal
    },
    commit: (workspaceId, signal) => {
      signal.throwIfAborted()
      cancellable.delete(workspaceId)
      importing.add(workspaceId)
    },
    end: (workspaceId, signal) => {
      if (cancellable.get(workspaceId)?.signal === signal) {
        cancellable.delete(workspaceId)
      }
      importing.delete(workspaceId)
    },
    cancel: (workspaceId) => {
      const controller = cancellable.get(workspaceId)
      controller?.abort(new Error('cancelled'))
      return controller !== undefined || !importing.has(workspaceId)
    }
  }
}
