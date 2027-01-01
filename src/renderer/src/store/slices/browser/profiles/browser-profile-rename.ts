import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { BrowserSlice } from '../browser-slice-contract'

/** Renames a profile on the host that keeps it, then reports the saved name. */
export function createBrowserProfileRename(
  onRenamed: (hostId: ExecutionHostId, profile: BrowserSessionProfile) => void
): BrowserSlice['renameBrowserSessionProfile'] {
  return async (profileId, label, hostId) => {
    const host = parseExecutionHostId(hostId)
    try {
      const profile =
        host?.kind === 'runtime'
          ? (
              await callRuntimeRpc(
                { kind: 'environment', environmentId: host.environmentId },
                'browser.profileRename',
                { profileId, label },
                { timeoutMs: 15_000 }
              )
            ).profile
          : await window.api.browser.sessionRenameProfile({ profileId, label })
      if (profile) {
        onRenamed(hostId, profile)
      }
      return profile
    } catch {
      return null
    }
  }
}
