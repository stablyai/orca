import {
  REMOTE_RUNTIME_UNREACHABLE_RE,
  withRemoteRuntimeConnectionHint
} from '#shared/remote-runtime/remote-runtime-connection-hint'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import type { KnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { isRuntimeRelayEndpoint } from '#shared/remote-runtime/pairing/runtime-relay-endpoint'

const WSL_CONNECT_PLACE = 'Settings → Remote Orca Servers'

export function withRuntimeUnreachableHint(
  environment: Pick<KnownRuntimeEnvironment, 'orcadDeployment' | 'sshAccess'>,
  message: string,
  endpoint: string | null | undefined
): string {
  const host = classifyRuntimeEnvironmentHost(environment)
  switch (host.kind) {
    case 'network':
      // A Relay link already crosses networks and has no direct address for Tailscale.
      return endpoint && isRuntimeRelayEndpoint(endpoint)
        ? message
        : withRemoteRuntimeConnectionHint(message, endpoint)
    case 'ssh':
      // An SSH tunnel already crosses networks; Tailscale cannot help it.
      return message
    case 'wsl':
      // WSL is reached locally through wsl.exe; a Tailscale hint cannot help.
      // A message that already says where to connect needs no second advice.
      return REMOTE_RUNTIME_UNREACHABLE_RE.test(message) && !message.includes(WSL_CONNECT_PLACE)
        ? `${message} The Orca server in the WSL distro ${host.deployment.distro} isn’t answering; connect it again in ${WSL_CONNECT_PLACE} → WSL hosts.`
        : message
  }
}
