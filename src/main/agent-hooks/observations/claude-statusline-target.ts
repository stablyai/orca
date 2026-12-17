import type { RateLimitRuntimeTarget } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getPtyIdForPaneKey } from '../../ipc/pty/pane/key-state'
import { ptyOwnership } from '../../ipc/pty/provider/ownership-state'
import { wslBridgePtyPresence } from '../wsl-relay/wsl-bridge-pty-presence'

// Capture the launch before lazy loading or auth preparation can outlive the pane binding.
export function claudeStatusLineTarget(paneKey?: string | null): RateLimitRuntimeTarget | null {
  const ptyId = paneKey && getPtyIdForPaneKey(paneKey)
  if (ptyId && ptyOwnership.get(ptyId) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const distro = ptyId ? wslBridgePtyPresence.distroKeyForPty(ptyId) : undefined
  if (distro !== undefined) {
    return distro ? { runtime: 'wsl', wslDistro: distro } : null
  }
  if (process.platform === 'win32' && paneKey && !ptyId) {
    return null
  }
  return { runtime: 'host', wslDistro: null }
}
