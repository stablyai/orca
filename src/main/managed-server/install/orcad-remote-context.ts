import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { resolveOrcadRuntimeTarget } from '../lifecycle/orcad-runtime-target'
import { LINUX_LIBC_FIRST_PROBE } from '../../node-runtime/linux-libc-probe'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { prepareWindowsOrcadHost } from '../host-state/orcad-windows-host-preparation'
import {
  isWslOrcadHostTarget,
  type OrcadHostTarget,
  type OrcadHostTransport
} from './orcad-host-transport'
import {
  decideOrcadMachineHome,
  orcadMachineDataRoot,
  orcadMachineHomeDir,
  orcadMachineHomeProbeCommand,
  orcadMachineOwnershipUnresolvedMessage,
  parseOrcadMachineHomeProbe
} from '../host-state/orcad-machine-home'
import {
  orcadMachineClaimCommand,
  readOrcadMachineClaimAnswer
} from '../host-state/orcad-machine-claim-command'
import { execOrcadRemote, type OrcadRemoteExecTarget } from './orcad-remote-runtime-control'
import { readRemoteHomeCommand } from '../../ssh/remote-exec/ssh-remote-commands'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  normalizeRemoteHome,
  validateRemoteHome,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'
import { OrcadHostUnsupportedError } from '../../orcad/diagnostics/orcad-host-unavailable'
import {
  clearSshHostPlatformWindowsShellEvidence,
  rememberSshHostPlatform,
  sshHostPlatformProbeTicket
} from '../../ssh/remote-host/ssh-host-platform-memo'

const earlyHosts = new WeakMap<object, RemoteHostPlatform>()
export function sshFailureChain(error: unknown) {
  const chain = new Set<object>()
  while (error && typeof error === 'object' && !chain.has(error)) {
    chain.add(error)
    if (chain.size === 5) {
      break
    }
    try {
      error = 'cause' in error ? error.cause : undefined
    } catch {
      break
    }
  }
  return [...chain]
}
export function readEarlySshHostPlatform(error: unknown, chain = sshFailureChain(error)) {
  return chain.map((node) => earlyHosts.get(node)).find(Boolean)
}

/** Default SSH generic retains compatibility with lifecycle consumers requiring SSH-only fields. */
export type OrcadRemoteContext<Target extends OrcadHostTarget = SshTarget> = {
  activationRecord: OrcadActivationRecord
  /** Select a compatible runtime when host glibc is below the default pin's floor. */
  serverTarget: NodeRuntimeTarget
  connection: OrcadHostTransport
  host: RemoteHostPlatform
  /** Login or machine-specific home for shared-home isolation; userDataDir must follow the same owner. */
  remoteHome: string
  target: Target
  userDataDir: string
}

export async function resolveOrcadRemoteContext<Target extends OrcadHostTarget = SshTarget>(
  target: Target,
  connection: OrcadHostTransport,
  signal?: AbortSignal,
  detectedHost?: RemoteHostPlatform,
  /**
   * Facts the caller already read on this host. `loginHome` serves only login-home placement;
   * `firstLibcProbeOutput` answers the libc probe's first command, whose fallbacks still run.
   */
  known: {
    loginHome?: string
    firstLibcProbeOutput?: string
    /** Replaces the plain activation record read; WSL reads its connect snapshot here. */
    readActivationRecord?: (
      target: OrcadRemoteExecTarget & { remoteHome: string; userDataDir: string }
    ) => Promise<OrcadActivationRecord>
  } = {}
): Promise<OrcadRemoteContext<Target>> {
  const platformTicket = sshHostPlatformProbeTicket(target.id)
  if (!detectedHost && !isWslOrcadHostTarget(target)) {
    clearSshHostPlatformWindowsShellEvidence(target.id)
  }
  const neverWindows = isWslOrcadHostTarget(target)
  const host =
    detectedHost ?? (await detectRemoteHostPlatform(connection, { signal, neverWindows }))
  if (!host) {
    throw new OrcadHostUnsupportedError(
      isWslOrcadHostTarget(target)
        ? 'Orca’s server doesn’t support this WSL distro’s platform. Use an x64 or arm64 Linux distro.'
        : 'Orca’s server doesn’t support this SSH host’s platform.'
    )
  }
  const tagFailure = (error: unknown): never => {
    if (error && typeof error === 'object' && !isWslOrcadHostTarget(target)) {
      earlyHosts.set(error, host)
    }
    throw error
  }
  const remote = { conn: connection, host, signal }
  const { orcadHome: remoteHome, userDataDir } = await resolveOrcadMachineHome(
    remote,
    !isWslOrcadHostTarget(target),
    known.loginHome
  ).catch(tagFailure)
  let firstLibcProbeOutput = known.firstLibcProbeOutput
  const serverTarget = await resolveOrcadRuntimeTarget({
    conn: connection,
    host,
    signal,
    ...(firstLibcProbeOutput === undefined
      ? {}
      : {
          exec: async (command: string) => {
            if (command === LINUX_LIBC_FIRST_PROBE && firstLibcProbeOutput !== undefined) {
              const output = firstLibcProbeOutput
              firstLibcProbeOutput = undefined
              return output
            }
            // The fallbacks run exactly as the default exec would.
            return execCommand(connection, command, { signal, readOnly: true })
          }
        })
  }).catch(tagFailure)
  if (!isWslOrcadHostTarget(target)) {
    rememberSshHostPlatform(target.id, host, serverTarget, platformTicket)
  }
  if (isWindowsRemoteHost(host)) {
    // Prepare pinned Node before even reading activation state on Windows.
    await prepareWindowsOrcadHost({
      conn: connection,
      host,
      remoteHome,
      serverTarget,
      signal
    })
  }
  const activationRecord = await (known.readActivationRecord ?? readOrcadActivationRecord)({
    ...remote,
    remoteHome,
    userDataDir
  })
  return {
    activationRecord,
    serverTarget,
    connection,
    host,
    remoteHome,
    target,
    userDataDir
  }
}

/** Resolve per-machine state for shared POSIX homes; Windows and WSL retain login-home placement. */
export async function resolveOrcadMachineHome(
  remote: OrcadRemoteExecTarget,
  keyByMachine: boolean,
  knownLoginHome?: string
): Promise<{ loginHome: string; orcadHome: string; userDataDir: string }> {
  const { host } = remote
  if (!keyByMachine || isWindowsRemoteHost(host)) {
    const loginHome = normalizeRemoteHome(
      knownLoginHome ?? (await execOrcadRemote(remote, readRemoteHomeCommand(host))),
      host
    )
    if (!validateRemoteHome(loginHome, host)) {
      throw new Error(`Remote home is not a valid path: ${loginHome.slice(0, 100)}`)
    }
    return {
      loginHome,
      orcadHome: loginHome,
      userDataDir: joinRemotePath(host, loginHome, '.orca')
    }
  }
  const probe = parseOrcadMachineHomeProbe(
    await execOrcadRemote(remote, orcadMachineHomeProbeCommand(host)),
    host
  )
  const { loginHome } = probe
  let decision = decideOrcadMachineHome(probe, host)
  if (decision.kind === 'unresolved') {
    throw new Error(
      orcadMachineOwnershipUnresolvedMessage(
        decision.machineKey,
        probe.identity?.hostname ?? null,
        decision.cause
      )
    )
  }
  if (decision.kind === 'claim') {
    const won = readOrcadMachineClaimAnswer(
      await execOrcadRemote(remote, orcadMachineClaimCommand(host, loginHome, decision.machineKey))
    )
    if (won.state !== 'present') {
      throw new Error(won.message)
    }
    decision =
      won.machineKey === decision.machineKey
        ? { kind: 'login-home' }
        : { kind: 'machine-home', machineKey: decision.machineKey }
  }
  if (decision.kind === 'login-home') {
    return {
      loginHome,
      orcadHome: loginHome,
      userDataDir: joinRemotePath(host, loginHome, '.orca')
    }
  }
  const orcadHome = orcadMachineHomeDir(host, loginHome, decision.machineKey)
  await execOrcadRemote(remote, `umask 077; mkdir -p ${quotePosixShell(orcadHome)}`)
  return {
    loginHome,
    orcadHome,
    userDataDir: orcadMachineDataRoot(host, loginHome, decision.machineKey)
  }
}
