import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'
import type { LegacyRelayBridgedPane } from '../../../../shared/remote-runtime/relay/legacy-relay-bridge-contract'
import type { SshPendingPtyKill } from '../../../../shared/remote-runtime/ssh/ssh-pending-pty-kill'
import type { SshRemotePtyLease } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { PtyRetirementEvidence } from '../../../pty/process-retirement/pty-exit-proof'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { SshConnection } from '../../connection/ssh-connection'
import type { LegacyRelayClient, LegacyRelayOwnerClaim } from './legacy-relay-client'
import type {
  LegacyRelayEndpoint,
  LegacyRelayEndpointListing
} from '../endpoints/legacy-relay-endpoints'
import type { LegacyRelayPaneOwners } from './legacy-relay-pane-owners'

export type LegacyRelayReportPhase = EventProps<'ssh_host_server_legacy_relay_bridge'>['phase']

export type LegacyRelayBridgeHost = {
  leases: (targetId: string) => SshRemotePtyLease[]
  /** Ends the lease and any stop recorded on it: on the relay's proof, or on a stop it can't be sent. */
  retireLease: (targetId: string, relayPtyId: string, evidence: PtyRetirementEvidence) => void
  /** Persists a closed tab's stop on its lease, so a restart still sends it. */
  recordStop: (targetId: string, relayPtyId: string, pendingKill: SshPendingPtyKill) => void
  connection: (targetId: string) => SshConnection | null
  onPanesChanged: (panes: LegacyRelayBridgedPane[]) => void
  onData: (ptyId: string, data: string) => void
  onReplay: (ptyId: string, replay: string) => void
  onExit: (ptyId: string, code: number) => void
  report: (
    targetId: string,
    phase: LegacyRelayReportPhase,
    terminals: number,
    nodeMajor?: number | null
  ) => void
  /** Absent: relay-era `orca` commands are refused, as before this host served them. */
  remoteCli?: {
    runtime: () => OrcaRuntimeService | null
    /** The per-host browser-control switch (DESKTOP_BROWSER_BRIDGE_SETTING_LABEL). */
    allowed: (targetId: string) => boolean
  }
}

export type LegacyRelayEndpointState = {
  endpoint: LegacyRelayEndpoint
  client: LegacyRelayClient | null
  claim: LegacyRelayOwnerClaim | null
}

export type LegacyRelayTargetBridgeDeps = {
  targetId: string
  leases: () => SshRemotePtyLease[]
  /** Only on the relay's word: its exit report, or every relay answered and none holds it. */
  retireLease: (relayPtyId: string, proof: 'exit-observed' | 'absent') => void
  listEndpoints: (signal: AbortSignal) => Promise<LegacyRelayEndpointListing>
  openClient: (
    endpoint: LegacyRelayEndpoint,
    resume: LegacyRelayOwnerClaim | null
  ) => Promise<LegacyRelayClient>
  /** Only a dead socket proves its relay gone; anything else about a failed open is unverifiable. */
  endpointExited: (endpoint: LegacyRelayEndpoint) => Promise<boolean>
  onPanesChanged: () => void
  onData: (ptyId: string, data: string) => void
  onExit: (ptyId: string, code: number) => void
  onTerminalExited: (endpoint?: string) => void
  /** Ownership survives bridge replacement on reconnect. */
  owners: LegacyRelayPaneOwners
}
