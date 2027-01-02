import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** What the Fleet page opens with: whose fleet, and a dialog a menu asked for. */
export type FleetViewIntent = 'joinLink' | 'joinablePool'

export type FleetViewRequest = {
  target: RuntimeClientTarget
  intent: FleetViewIntent | null
  /** The server's name in this client, for a paired coordinator; null for this one. */
  label: string | null
  /** A host row to expand and scroll to, by the target coordinator's id for it; null for none. */
  hostId: string | null
  /** Bumped per open so the same intent asked twice opens its dialog twice. */
  seq: number
}

export const LOCAL_FLEET_VIEW: FleetViewRequest = {
  target: { kind: 'local' },
  intent: null,
  label: null,
  hostId: null,
  seq: 0
}
