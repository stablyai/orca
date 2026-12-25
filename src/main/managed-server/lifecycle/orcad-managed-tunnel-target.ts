import {
  getPreferredPairingOffer,
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  readManagedOrcadPublishedKey,
  readManagedOrcadPublishedPort,
  resolveManagedOrcadTunnelPort,
  type OrcadTunnelPortInput
} from './orcad-managed-bound-port'
import {
  OrcadManagedIdentityError,
  orcadIdentityRefusal,
  verifyManagedOrcadTunnelIdentity,
  type OrcadTunnelIdentity
} from './orcad-managed-tunnel-identity'
import { managedOrcadSlot } from './orcad-managed-runtime-context'
import { OrcadCrashLoopError, wakeManagedOrcadUnlessCrashLooping } from './orcad-managed-crash-loop'
import { resolveOrcadRemoteContext } from '../install/orcad-remote-context'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import type { PortForwardEntry } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'

export type OrcadManagedTunnelTargeting = {
  resolveRemotePort: (input: OrcadTunnelPortInput) => Promise<number>
  verifyIdentity: (environment: KnownRuntimeEnvironment) => Promise<OrcadTunnelIdentity>
  /** Wake only proven-stopped slots before rereading ports after foreign answers. */
  wakeStoppedServer?: (input: OrcadTunnelPortInput) => Promise<void>
  readPublishedPort?: (input: OrcadTunnelPortInput) => Promise<number | null>
  /** The server key this host's own slot publishes; null when unreadable. */
  readPublishedKey?: (input: OrcadTunnelPortInput) => Promise<string | null>
}

/** `replaced`: the host's own slot answers SSH with a server key other than the pinned one. */
export type OrcadForwardIdentity =
  | OrcadTunnelIdentity
  | { verdict: 'replaced'; detail: string; environment: { id: string; name: string } }

export const MANAGED_ORCAD_TUNNEL_TARGETING: OrcadManagedTunnelTargeting = {
  resolveRemotePort: resolveManagedOrcadTunnelPort,
  verifyIdentity: verifyManagedOrcadTunnelIdentity,
  wakeStoppedServer: wakeStoppedManagedOrcadForTunnel,
  readPublishedPort: readManagedOrcadPublishedPort,
  readPublishedKey: readManagedOrcadPublishedKey
}

// Stopped slots may have lost their port; waking publishes a new free port for the reread.
async function wakeStoppedManagedOrcadForTunnel(input: OrcadTunnelPortInput): Promise<void> {
  const access = getRuntimeSshAccess(input.environment)
  if (!access) {
    return
  }
  let wake: Awaited<ReturnType<typeof wakeManagedOrcadUnlessCrashLooping>>
  try {
    const context = await resolveOrcadRemoteContext(input.target, input.connection)
    wake = await wakeManagedOrcadUnlessCrashLooping(
      input.environment.id,
      input.target.label,
      managedOrcadSlot(context, access.remotePort)
    )
  } catch (error) {
    // Failed wake does not settle identity; reread and validate the resulting forward.
    console.warn('[ssh] Could not start the managed Orca server behind a foreign answer:', error)
    return
  }
  // The crash-loop reason beats the foreign-port mismatch the reread would report.
  if (wake.outcome === 'crash-loop') {
    throw new OrcadCrashLoopError(wake.detail)
  }
}

/** Tests may trust persisted ports without an identity round trip. */
export const PERSISTED_PORT_TARGETING: OrcadManagedTunnelTargeting = {
  resolveRemotePort: async ({ environment }) => getRuntimeSshAccess(environment)?.remotePort ?? 0,
  verifyIdentity: async () => ({ verdict: 'verified' })
}

type VerifiedOrcadForwardArgs = {
  targetId: string
  connection: SshConnection
  forwards: Pick<SshPortForwardManager, 'addForward' | 'removeForwardAndWait'>
  localPort: number
  label: string
  remotePort: number
  /** Without a reread, foreign answers fail immediately. */
  rereadRemotePort?: () => Promise<number>
  /** Omit when the caller validates identity itself. */
  verify?: (localPort: number) => Promise<OrcadForwardIdentity>
  requireVerified?: boolean
  stillCurrent: () => boolean | Promise<() => boolean>
}

export type OrcadTunnelStartChecks = Pick<
  VerifiedOrcadForwardArgs,
  'rereadRemotePort' | 'verify'
> & {
  /** Persisted preferred port when the server bound elsewhere. */
  preferredPort?: number
}

export async function environmentForwardChecks(
  targeting: OrcadManagedTunnelTargeting,
  input: OrcadTunnelPortInput,
  repairOnly = false
): Promise<
  Required<
    Pick<VerifiedOrcadForwardArgs, 'remotePort' | 'rereadRemotePort' | 'verify' | 'requireVerified'>
  >
> {
  return {
    remotePort: await targeting.resolveRemotePort(input),
    requireVerified: repairOnly,
    rereadRemotePort: async () => {
      if (!repairOnly) {
        await targeting.wakeStoppedServer?.(input)
      }
      return targeting.resolveRemotePort(input)
    },
    verify: async () => {
      const identity = await targeting.verifyIdentity(input.environment)
      if (identity.verdict !== 'foreign' || !targeting.readPublishedKey) {
        return identity
      }
      // A refusal from the slot's own new server is a replaced pairing, not a port another Orca took.
      const publishedKey = await targeting.readPublishedKey(input)
      return publishedKey &&
        publishedKey !== getPreferredPairingOffer(input.environment).publicKeyB64
        ? { verdict: 'replaced', detail: identity.detail, environment: input.environment }
        : identity
    }
  }
}

export async function verifyExistingOrcadForward(
  forward: Pick<PortForwardEntry, 'localPort' | 'remotePort'>,
  checks: Awaited<ReturnType<typeof environmentForwardChecks>>,
  stillCurrent: VerifiedOrcadForwardArgs['stillCurrent']
): Promise<boolean> {
  if (forward.remotePort !== checks.remotePort) {
    return false
  }
  const identity = await checks.verify(forward.localPort)
  if (!(await prepareCurrentTunnelCheck(stillCurrent))()) {
    return false
  }
  if (identity.verdict === 'unreachable' || identity.verdict === 'foreign') {
    return false
  }
  if (identity.verdict !== 'verified') {
    throw forwardIdentityFailure(forward.remotePort, identity)
  }
  return true
}

/** Remove superseded forwards; retry foreign ports once. Pinned-server token refusals fail immediately. */
export async function forwardToVerifiedOrcad(
  args: VerifiedOrcadForwardArgs
): Promise<PortForwardEntry | null> {
  let remotePort = args.remotePort
  for (let attempt = 0; ; attempt++) {
    const forward = await addCurrentForward(args, remotePort)
    if (!forward) {
      return null
    }
    let retained = false
    let identity: OrcadForwardIdentity
    try {
      identity = args.verify ? await args.verify(forward.localPort) : { verdict: 'verified' }
      if (!(await prepareCurrentTunnelCheck(args.stillCurrent))()) {
        return null
      }
      if (identity.verdict === 'verified' || identity.verdict === 'unreachable') {
        if (identity.verdict === 'unreachable') {
          if (args.requireVerified) {
            throw new Error(identity.detail)
          }
          console.warn(
            `[ssh] Managed Orca server did not answer through its tunnel: ${identity.detail}`
          )
        }
        retained = true
        return forward
      }
    } finally {
      if (!retained) {
        await args.forwards.removeForwardAndWait(forward.id)
      }
    }
    if (identity.verdict === 'unpaired' || identity.verdict === 'replaced') {
      throw forwardIdentityFailure(remotePort, identity)
    }
    const reread =
      attempt === 0 && args.rereadRemotePort ? await args.rereadRemotePort() : remotePort
    if (reread === remotePort || !(await prepareCurrentTunnelCheck(args.stillCurrent))()) {
      throw orcadIdentityRefusal(remotePort, identity)
    }
    remotePort = reread
  }
}

function forwardIdentityFailure(
  remotePort: number,
  identity: Exclude<OrcadForwardIdentity, { verdict: 'verified' }>
): Error {
  return identity.verdict === 'replaced'
    ? OrcadManagedIdentityError.replacedServer(identity.environment, identity.detail)
    : orcadIdentityRefusal(remotePort, identity)
}

async function addCurrentForward(
  args: VerifiedOrcadForwardArgs,
  remotePort: number
): Promise<PortForwardEntry | null> {
  // Quit's tunnel shutdown may run before a late lazy-stack import reaches here; no ssh -L may outlive it.
  if (isHostShuttingDown()) {
    return null
  }
  const forward = await args.forwards.addForward(
    args.targetId,
    args.connection,
    args.localPort,
    '127.0.0.1',
    remotePort,
    args.label
  )
  let retained = false
  try {
    if (args.localPort !== 0 && forward.localPort !== args.localPort) {
      throw new Error('Managed Orca tunnel bound an unexpected local port.')
    }
    retained = !isHostShuttingDown() && (await prepareCurrentTunnelCheck(args.stillCurrent))()
    return retained ? forward : null
  } finally {
    if (!retained) {
      await args.forwards.removeForwardAndWait(forward.id)
    }
  }
}

async function prepareCurrentTunnelCheck(
  check: VerifiedOrcadForwardArgs['stillCurrent']
): Promise<() => boolean> {
  const current = await check()
  return typeof current === 'function' ? current : () => current
}
