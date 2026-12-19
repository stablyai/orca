export type AgentFile = { path: string; link: string | null; unreviewed: boolean }

export type AgentMcpServer = {
  name: string
  transport: string
  command: string | null
  url: string | null
  envKeys: string[]
  headerKeys: string[]
}

export type AgentOverview = {
  project: string | null
  error: string | null
  /** The branch review state is compared with; null when it cannot be told. */
  base: string | null
  agents: (AgentFile & { name: string; description: string; model: string | null })[]
  skills: (AgentFile & { name: string; description: string })[]
  mcpServers: (AgentFile & AgentMcpServer)[]
  instructions: AgentFile[]
  problems: { path: string; message: string }[]
}

export type AgentDetail = AgentFile & {
  name: string
  description: string
  model: string | null
  tools: string[] | null
  skills: { name: string; file: AgentFile | null }[]
  mcpServers: { name: string; server: AgentMcpServer | null }[] | null
  prompt: string
  clipped: boolean
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    agents: { input: Record<string, never>; output: AgentOverview }
    agentDetail: { input: { path: string }; output: { agent: AgentDetail | null; error: string | null } }
  }
}
