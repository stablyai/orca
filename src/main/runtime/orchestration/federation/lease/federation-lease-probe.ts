import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import type { FederationProbeOutcome } from './federation-lease-transitions'

export type FederationLeaseConfig = {
  probeIntervalMs: number
  probeTimeoutMs: number
  suspectAfterMs: number
  evidenceIntervalMs: number
  /** A quiet laptop is suspect this long before it counts as away. */
  laptopGraceMs: number
  /** An away host is lost after this long (away_ttl). */
  awayMaxMs: number
}

export function federationLeaseConfig(env: NodeJS.ProcessEnv = process.env): FederationLeaseConfig {
  const ms = (value: string | undefined, fallback: number, min: number) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= min ? parsed : fallback
  }
  const probeIntervalMs = ms(env.ORCA_FEDERATION_LEASE_PROBE_MS, 10_000, 1_000)
  return {
    probeIntervalMs,
    probeTimeoutMs: Math.min(8_000, probeIntervalMs),
    // Three missed probes, so one slow answer is never suspect.
    suspectAfterMs: ms(env.ORCA_FEDERATION_LEASE_SUSPECT_MS, 45_000, 3 * probeIntervalMs),
    evidenceIntervalMs: ms(env.ORCA_FEDERATION_LEASE_EVIDENCE_MS, 30_000, 5_000),
    laptopGraceMs: ms(env.ORCA_FEDERATION_LAPTOP_GRACE_MS, 120_000, 0),
    awayMaxMs: ms(env.ORCA_FEDERATION_AWAY_MAX_MS, 7 * 24 * 3_600_000, 60_000)
  }
}

/** One status read of a paired server, pinned to the pairing it resolved and sent as background work.
 *  Never lost from here: errors, an unpairing and silence all leave the lease to evidence or the user. */
export async function probeLeasedServer(
  transport: OrchestrationEnvironmentTransport,
  probeTimeoutMs: number,
  environmentId: string
): Promise<FederationProbeOutcome> {
  try {
    if ((await transport.hasEnvironment?.(environmentId)) === false) {
      return { kind: 'unreachable', condition: 'unpaired' }
    }
    const server = await transport.resolve(environmentId)
    const response = await transport.call(
      environmentId,
      'status.get',
      // Routed through the shared status refresh, which ignores params and coalesces with other readers.
      undefined,
      probeTimeoutMs,
      undefined,
      server.pairingRevision,
      { background: true }
    )
    if (!response.ok) {
      return { kind: 'unreachable' }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers RuntimeStatus; only optional fields are read.
    const status = response.result as Partial<RuntimeStatus> | undefined
    return {
      kind: 'answered',
      runtimeId: response._meta.runtimeId,
      hostIncarnation: typeof status?.hostIncarnation === 'string' ? status.hostIncarnation : null,
      peerFingerprint: server.peerFingerprint,
      wakeHolds: Array.isArray(status?.wakeHolds) ? status.wakeHolds : [],
      gatewayPaused: status?.gatewayPaused === true || status?.relayPaused === true
    }
  } catch {
    return { kind: 'unreachable' }
  }
}
