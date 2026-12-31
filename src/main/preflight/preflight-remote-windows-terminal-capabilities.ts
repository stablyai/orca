import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import type { RemoteWindowsTerminalCapabilities } from '#shared/rpc-contract/preflight/preflight-rpc-results'

export async function detectRemoteWindowsTerminalCapabilities(args: {
  connectionId: string
}): Promise<RemoteWindowsTerminalCapabilities> {
  throw new SshHostNotServedError(args.connectionId)
}
