import { useEffect, useState, useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import { onWorkspaceCleanupRunFinished } from '@/components/workspace-cleanup/events/workspace-cleanup-run-finished-window-event'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { OrcaChatHistoryDiskUsage } from '../../../../../../shared/workspace-cleanup/orca-chat-history-disk-usage'

const DISK_USAGE_TIMEOUT_MS = 10_000

/** What the host's Orca chat history takes; null until read, or when the host can't say. */
export function useOrcaChatHistoryDiskUsage(
  owner: RuntimeClientTarget,
  /** False while settings search hides the row: skips the RPC until visible. */
  shown: boolean
): OrcaChatHistoryDiskUsage | null {
  const environmentId = runtimeTargetEnvironmentId(owner)
  const ownerKey = environmentId ?? 'local'
  const windowVisible = useSyncExternalStore(
    subscribeWindowParkVisibility,
    getWindowParkVisible,
    getWindowParkVisible
  )
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{
    ownerKey: string
    revision: number
    usage: OrcaChatHistoryDiskUsage | null
  } | null>(null)
  const readRevision = state?.ownerKey === ownerKey ? state.revision : null

  useEffect(
    () =>
      onWorkspaceCleanupRunFinished((detail) => {
        if ((detail.environmentId ?? 'local') === ownerKey) {
          setRevision((value) => value + 1)
        }
      }),
    [ownerKey]
  )

  useEffect(() => {
    if (!shown || !windowVisible || readRevision === revision) {
      return
    }
    const target = runtimeTargetForOwnerEnvironment(environmentId)
    let current = true
    void callRuntimeRpc<OrcaChatHistoryDiskUsage>(
      target,
      'workspaceCleanup.orcaChatHistoryDiskUsage',
      undefined,
      { timeoutMs: DISK_USAGE_TIMEOUT_MS }
    ).then(
      (usage) => {
        if (current) {
          setState({ ownerKey, revision, usage })
        }
      },
      // An older host lacks the method; a failed stat shows no badge.
      () => {
        if (current) {
          setState({ ownerKey, revision, usage: null })
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId, ownerKey, revision, readRevision, shown, windowVisible])

  return state?.ownerKey === ownerKey ? state.usage : null
}
