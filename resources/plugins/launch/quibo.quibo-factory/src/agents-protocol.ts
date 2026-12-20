export type AgentFile = { path: string; link: string | null; unreviewed: boolean }

export type AgentMcpServer = {
  name: string
  transport: string
  command: string | null
  url: string | null
  envKeys: string[]
  headerKeys: string[]
}

export type DefinitionKind = 'agent' | 'skill'

export type AgentOverview = {
  project: string | null
  error: string | null
  /** The branch review state is compared with; null when it cannot be told. */
  base: string | null
  agents: (AgentFile & { name: string; description: string; model: string | null })[]
  skills: (AgentFile & { name: string; description: string })[]
  mcpServers: (AgentFile & AgentMcpServer)[]
  instructions: AgentFile[]
  disabled: { kind: DefinitionKind; path: string; name: string }[]
  /** Sent back with every change, so an edit cannot land in another project. */
  key: string
  problems: { path: string; message: string }[]
}

export type DefinitionTarget = { key: string; kind: DefinitionKind }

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

export type OrgDefinition = {
  kind: DefinitionKind
  name: string
  description: string
  disabled: boolean
  version: number
}

export type OrgDefinitions = {
  /** Host of the engine URL; null when no engine is set. */
  organisation: string | null
  definitions: OrgDefinition[]
  error: string | null
}

type OrgTarget = { organisation: string; kind: DefinitionKind; name: string }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    agents: { input: Record<string, never>; output: AgentOverview }
    agentDetail: { input: { path: string }; output: { agent: AgentDetail | null; error: string | null } }
    definitionOpen: {
      input: DefinitionTarget & { path: string }
      output: { error: string | null; content?: string; version?: string }
    }
    definitionSave: {
      input: DefinitionTarget & { path: string; content: string; version: string }
      output: { error: string | null }
    }
    definitionCreate: {
      input: DefinitionTarget & { name: string; content: string }
      output: { error: string | null }
    }
    definitionToggle: {
      input: DefinitionTarget & { path: string; enabled: boolean }
      output: { error: string | null }
    }
    orgDefinitions: { input: Record<string, never>; output: OrgDefinitions }
    orgDefinitionOpen: {
      input: OrgTarget
      output: { error: string | null; content?: string; version?: number }
    }
    orgDefinitionSave: {
      input: OrgTarget & { content: string; version: number | null }
      output: { error: string | null }
    }
    orgDefinitionToggle: {
      input: OrgTarget & { disabled: boolean }
      output: { error: string | null }
    }
  }
}
