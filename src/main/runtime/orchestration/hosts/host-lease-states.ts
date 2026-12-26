import type { HostLeaseState } from '#shared/orchestration/hosts/host-registry-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** An orchestration runtime with its liveness lease monitor. */
export type LeaseSourceRuntime = {
  readonly parts: {
    readonly orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'getFederationLeases'
    >
  }
}

/** Each paired server's lease state, read live from the runtime's lease monitor. */
export function readHostLeaseStates(runtime: LeaseSourceRuntime): Map<string, HostLeaseState> {
  return new Map([...readHostLeases(runtime)].map(([env, lease]) => [env, lease.state]))
}

export type HostLease = { state: HostLeaseState; hostIncarnation: string | null }

/** Each paired server's lease state and the host incarnation that last answered. */
export function readHostLeases(runtime: LeaseSourceRuntime): Map<string, HostLease> {
  return new Map(
    runtime.parts.orchestration
      .getFederationLeases()
      .list()
      .servers.map((server) => [
        server.environmentId,
        { state: server.state, hostIncarnation: server.hostIncarnation }
      ])
  )
}
