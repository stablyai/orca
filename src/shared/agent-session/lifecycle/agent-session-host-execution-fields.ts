/** What a status summary says about the provider child this host runs for the session. */
export type AgentSessionHostExecutionFields = {
  /** Present only while this host has the provider child executing the session. */
  hostExecutionOwned?: true
  /** With `hostExecutionOwned`: whether that child has proven its start. `starting` is a
   *  published session whose provider has not yet answered startup; absent on older hosts. */
  hostExecutionPhase?: 'starting' | 'ready'
  /** While `starting`: the MCP servers handed to an agent that has not opened its session yet. It
   *  may be connecting them, and does not say which one it waits on. Older hosts omit it. */
  startingMcpServers?: readonly string[]
}
