import { ClaimedAgentPtyOwnerRegistry } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'

// Coordinate claims across provider boundaries, including shared namespaces reached through different relays.
export const agentSessionOwners = new ClaimedAgentPtyOwnerRegistry()
