/** The pairing a WSL connect verifies its server with, and whether a refusal may be repaired. */
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { WslOrcadConnectionDependencies } from './wsl-orcad-connection-types'
import type { WslOrcadConnectDeployOptions } from './wsl-orcad-launch-contract'
import { verifyWslOrcadIdentity, type WslOrcadPairingRecovery } from './wsl-orcad-pairing-identity'

/** A check that could not reach the server proves nothing; a strict connect saves nothing on it. */
export class WslOrcadIdentityUnverifiedError extends Error {
  constructor(distro: string, detail: string) {
    super(
      `Orca couldn't confirm the server in ${distro} is this host's (${detail}). Nothing was ` +
        'changed. Try again in a moment.'
    )
    this.name = 'WslOrcadIdentityUnverifiedError'
  }
}

/** The deploy's options, and how a connect for a replaced distro pairs. */
export type WslConnectPairingOptions = WslOrcadConnectDeployOptions & {
  intent?: unknown
  /** The distro was replaced; its server enrolls from its startup offer, as an Add's does. */
  freshPairing?: boolean
  /** Only a server proven this host's may connect; an unanswered check refuses. */
  requireVerifiedIdentity?: boolean
}

/** Update/Force, a set-aside, a fresh pairing or a strict check needs its own connect, never a pending one's. */
export function joinsPendingConnect(options: WslConnectPairingOptions): boolean {
  return (
    !options.intent &&
    !options.setAsideLeftovers &&
    !options.freshPairing &&
    !options.requireVerifiedIdentity
  )
}

/** Null when the user's Connect accepts a replaced distro: that one alone pairs strictly or afresh. */
export async function distroIdToHold(
  { recordedDistroId }: Pick<WslOrcadConnectionDependencies, 'recordedDistroId'>,
  options: WslConnectPairingOptions,
  environmentId: string
): Promise<string | null> {
  const accepted = options.requireVerifiedIdentity || options.freshPairing
  return accepted ? null : ((await recordedDistroId?.(environmentId)) ?? null)
}

export async function wslConnectPairing(
  dependencies: Pick<
    WslOrcadConnectionDependencies,
    'getPairingOffer' | 'pairingRecovery' | 'verifyIdentity'
  >,
  connect: Pick<WslConnectPairingOptions, 'freshPairing' | 'requireVerifiedIdentity'>,
  options: {
    environmentId: string
    distro: string
    /** The pairing this desktop enrolled with, stored or live. */
    enrolled: () => Promise<PairingOffer | null>
  }
): Promise<{
  paired: PairingOffer | null
  recovery: WslOrcadPairingRecovery | undefined
  verifyIdentity: WslOrcadConnectionDependencies['verifyIdentity']
}> {
  const verify = dependencies.verifyIdentity ?? verifyWslOrcadIdentity
  const verifyIdentity: WslOrcadConnectionDependencies['verifyIdentity'] =
    connect.requireVerifiedIdentity
      ? async (pairingOffer, readiness) => {
          const identity = await verify(pairingOffer, readiness)
          if (identity.verdict === 'unreachable') {
            throw new WslOrcadIdentityUnverifiedError(options.distro, identity.detail)
          }
          return identity
        }
      : dependencies.verifyIdentity
  if (connect.freshPairing) {
    return { paired: null, recovery: undefined, verifyIdentity }
  }
  const { environmentId } = options
  const persisted = (await dependencies.getPairingOffer?.(environmentId)) ?? null
  return {
    paired: persisted ?? (await options.enrolled()),
    // Repair only persisted enrollment; an in-progress Add has no stored record to repair.
    recovery:
      persisted && dependencies.pairingRecovery
        ? { ...dependencies.pairingRecovery, environmentId }
        : undefined,
    verifyIdentity
  }
}
