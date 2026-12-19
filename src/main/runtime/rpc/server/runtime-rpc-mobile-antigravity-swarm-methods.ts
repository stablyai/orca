// Antigravity Swarm state lives on the execution host alongside the agent's brain/ directory.
export const MOBILE_ANTIGRAVITY_SWARM_RPC_METHODS = [
  'antigravitySwarm.memberTranscript',
  'antigravitySwarm.messages',
  'antigravitySwarm.read',
  'antigravitySwarm.readFrame',
  'antigravitySwarm.subscribe',
  'antigravitySwarm.unsubscribe'
] as const
