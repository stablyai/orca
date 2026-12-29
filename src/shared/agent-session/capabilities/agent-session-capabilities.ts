/** Branch on declared capabilities, not agent names. Sessions may narrow them (legacy Codex history cannot rewind), never widen them; plain data crosses the wire unchanged. */
export type AgentSessionCapabilities = {
  /** Roll the conversation back to before a turn. */
  rewind: boolean
  /** Rewind starts a fresh agent session that Orca hands the kept history, instead of the agent's own rollback. */
  portableRewind?: true
  /** Copy into a new chat: the agent's own copy through any finished turn (`checkpoint`) or only the
   *  latest one (`tip`), or a fresh agent session Orca hands the history through any finished turn (`portable`). */
  fork?: 'checkpoint' | 'tip' | 'portable'
  /** With `tip`: Orca forks the replies the agent's own copy can't reach, as `portable` does. */
  portableFork?: true
  /** Compact the conversation's context on request: offers the `/compact` command. */
  compact: boolean
  /** `/compact` takes free text that steers the summary; absent where the agent would drop it. */
  compactInstructions?: boolean
  /** `/compact` runs while background tasks keep running; absent, it waits for them to end. */
  compactBesideBackgroundTasks?: boolean
  /** `/mcp` opens Orca's panel for the agent's MCP servers (`agentSession.mcp`). */
  mcpServers?: boolean
  /** A goal the user can set and change on the thread. */
  threadGoal: boolean
  /** Turns report how much of the context window they used. */
  contextUsage: boolean
  /** Prompts may carry images. */
  imagePrompts: boolean
  /** Direct image attachments the adapter accepts in one message, when it enforces a count. */
  maxImagesPerMessage?: number
  /** A message sent while a turn runs: handed to the running agent at once (`inject`), or held by
   *  Orca and sent as the next prompt once the turn ends (`queue`). */
  steering: 'inject' | 'queue'
  /** provider enforces its launch permission setting; orca answers emitted requests by the session setting. Provider settings still control when requests are emitted, so this is not sandboxing. */
  approvalEnforcement: 'provider' | 'orca'
}
