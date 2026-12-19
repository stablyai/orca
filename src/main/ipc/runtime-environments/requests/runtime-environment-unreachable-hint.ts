import {
  REMOTE_RUNTIME_UNREACHABLE_RE,
  withRemoteRuntimeConnectionHint
} from '../../../../shared/remote-runtime/remote-runtime-connection-hint'
import { classifyRuntimeEnvironmentHost } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'

export function withRuntimeUnreachableHint(
  environment: Pick<KnownRuntimeEnvironment, 'orcadDeployment' | 'sshAccess'>,
  message: string,
  endpoint: string | null | undefined
): string {
  const host = classifyRuntimeEnvironmentHost(environment)
  switch (host.kind) {
    case 'network':
      return withRemoteRuntimeConnectionHint(message, endpoint)
    case 'ssh':
      // An SSH tunnel already crosses networks; Tailscale cannot help it.
      return message
    case 'wsl':
      // WSL is reached locally through wsl.exe; a Tailscale hint cannot help.
      return REMOTE_RUNTIME_UNREACHABLE_RE.test(message)
        ? `${message} The Quibo server in the WSL distro ${host.deployment.distro} isn’t answering; connect it again in Settings → Remote Quibo Servers → WSL hosts.`
        : message
  }
}
