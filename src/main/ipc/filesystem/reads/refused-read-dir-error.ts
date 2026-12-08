import { explainUnregisteredWslDistroRead } from '../../../wsl/discovery/wsl-distro-unregistered-read'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'

/**
 * The error fs:readDir rethrows. A stopped distro's refusal also asks main to tell renderers once
 * that distro runs, however it starts, so the explorer re-lists instead of keeping "not running".
 */
export async function explainRefusedReadDir(
  error: unknown,
  args: { connectionId?: string | null }
): Promise<unknown> {
  if (!args.connectionId) {
    broadcastWhenRefusedWslDistroRuns(error)
  }
  return explainUnregisteredWslDistroRead(error, args)
}
