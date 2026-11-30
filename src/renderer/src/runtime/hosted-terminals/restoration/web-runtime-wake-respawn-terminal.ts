// The one terminal a mirrored workspace opens again after the host woke without its PTYs.
import { createWebRuntimeSessionTerminal } from '../creation/web-runtime-terminal-creation'
import {
  beginWebRuntimeWakeTerminalRespawn,
  endWebRuntimeWakeTerminalRespawn
} from './web-runtime-wake-terminal-respawn'

/** Null when a respawn for this workspace is already running. */
export function respawnWebRuntimeTerminalAfterWake(
  worktreeId: string,
  environmentId: string
): Promise<unknown> | null {
  if (!beginWebRuntimeWakeTerminalRespawn(worktreeId)) {
    return null
  }
  return createWebRuntimeSessionTerminal({
    worktreeId,
    environmentId,
    activate: true,
    selectWorktree: false
  }).finally(() => endWebRuntimeWakeTerminalRespawn(worktreeId))
}
