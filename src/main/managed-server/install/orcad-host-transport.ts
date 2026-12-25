import type { PreparedLaunchSshAuthSock } from './orcad-ssh-auth-sock'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { WslOrcadHostTarget } from '../../wsl/orcad/wsl-orcad-host-target'
import type { RemoteInstallTransport } from './remote-install-transport'
import type { OrcadLaunchDetach } from './orcad-remote-launch'

/** Host target for in-place local Linux orcad management without SSH or WSL. */
export type LocalOrcadHostTarget = {
  readonly kind: 'local'
  readonly id: string
  readonly label: string
}

/** Only id/label have the same meaning across host kinds. */
export type OrcadHostTarget = SshTarget | WslOrcadHostTarget | LocalOrcadHostTarget

export function isWslOrcadHostTarget(target: OrcadHostTarget): target is WslOrcadHostTarget {
  return 'kind' in target && target.kind === 'wsl'
}

export function isLocalOrcadHostTarget(target: OrcadHostTarget): target is LocalOrcadHostTarget {
  return 'kind' in target && target.kind === 'local'
}

export function isSshOrcadHostTarget(target: OrcadHostTarget): target is SshTarget {
  return !isWslOrcadHostTarget(target) && !isLocalOrcadHostTarget(target)
}

export type OrcadLaunchOptions = {
  preparedSshAuthSock?: PreparedLaunchSshAuthSock | null
  /** The user's own act: WSL launches only. */
  setAsideLeftovers?: boolean
}

export type OrcadHostTransport = RemoteInstallTransport & {
  readonly cleanupTransport?: OrcadHostTransport
  /** Verify bytes in a new private payload. The caller owns publication and cleanup. */
  readonly uploadPrivatePayload?: (
    source: string,
    destination: string,
    signal?: AbortSignal
  ) => Promise<void>
  getTarget(): OrcadHostTarget
  /** Absent on SSH, which detaches with nohup. */
  readonly orcadLaunchDetach?: OrcadLaunchDetach
  /** The user asked to set the last server's leftover files aside, once it is proven gone. */
  readonly orcadSetAsideLeftovers?: boolean
  /** Pass client-only host facts at launch; SSH adds none. */
  readonly orcadLaunchEnv?: (
    launch: OrcadLaunchEnvRequest
  ) => Promise<readonly OrcadLaunchEnvEntry[]>
  /** The same host with `signal` also cancelling every command; its cleanup transport stays uncancelled. */
  readonly withOperationSignal?: (signal: AbortSignal) => OrcadHostTransport
  /** POSIX transport whose every host command first runs the fence statement. */
  readonly withCommandFence?: (fence: string) => OrcadHostTransport
  /** True when exec channels forward an SSH agent over a persistent SSH session (ssh2 or ControlMaster). */
  readonly hasPersistentAgentForwarding?: () => boolean
  /** True once the underlying SSH session has been permanently disposed. */
  readonly isDisposed?: () => boolean
  /** Current SSH connection status when backed by an SshConnection. */
  readonly getState?: () => { status: string }
}

/** The slot being launched; entries only its own build understands must check the version. */
export type OrcadLaunchEnvRequest = { readonly fullVersion: string }

/** `keep-existing` applies the value only when the launching shell has none, so a user's own setting wins. */
export type OrcadLaunchEnvEntry = readonly [name: string, value: string, mode?: 'keep-existing']
