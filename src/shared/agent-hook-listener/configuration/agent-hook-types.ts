import type { AgentHookWriteTarget } from './agent-hook-consent'
// Shared renderer IPC/install contract; keep one protocol version for server and per-agent services.

export const AGENT_HOOK_TARGETS = [
  'claude',
  'openclaude',
  'codex',
  'qoder',
  'qoder-cn',
  'qwen-code',
  'codebuddy',
  'gemini',
  'antigravity',
  'amp',
  'cursor',
  'droid',
  'command-code',
  'grok',
  'copilot',
  'hermes',
  'devin',
  'kimi',
  'muse',
  'zcode',
  'dsh',
  'jcode',
  'kiro'
] as const
export type AgentHookTarget = (typeof AGENT_HOOK_TARGETS)[number]

export function isAgentHookTarget(value: unknown): value is AgentHookTarget {
  return typeof value === 'string' && AGENT_HOOK_TARGETS.some((agent) => agent === value)
}

export type AgentHookInstallState = 'installed' | 'not_installed' | 'partial' | 'error' | 'skipped'

export type AgentHookInstallFailureKind = 'parse' | 'read' | 'write' | 'race' | 'version'

export type AgentHookInstallSkipReason =
  | 'agent_disabled'
  | 'cli_not_found'
  | 'cli_presence_unknown'
  | 'hooks_disabled'
  | 'not_consented'

export type AgentHookInstallStatus = {
  agent: AgentHookWriteTarget
  state: AgentHookInstallState
  configPath: string
  /** Other files carrying this agent's managed hooks; configPath is the one state and detail describe. */
  additionalConfigPaths?: string[]
  managedHooksPresent: boolean
  /** Overrides artifact presence when the provider also counts support files. */
  hasManagedEntries?: boolean
  detail: string | null
  /** Stable copy code for a reader; detail remains English. */
  detailCode?: string
  skipReason?: AgentHookInstallSkipReason
  errorCode?: string
  failureKind?: AgentHookInstallFailureKind
}

export function getAgentHookConfigPaths(
  status: Pick<AgentHookInstallStatus, 'configPath' | 'additionalConfigPaths'>
): string[] {
  return [status.configPath, ...(status.additionalConfigPaths ?? [])].filter(Boolean)
}

export type ManagedHostAgentHookState = 'available' | 'unavailable' | 'unsupported'

/** Forward-compatible hook row from a remote server that may know newer agents, states, or skip reasons. */
export type RemoteAgentHookInstallStatus = {
  agent: string
  state: string
  configPath: string
  additionalConfigPaths?: string[]
  managedHooksPresent: boolean
  detail: string | null
  skipReason?: string
}

export type ManagedHostAgentHookStatus = {
  environmentId: string
  environmentName: string
  sshTargetId: string
  state: ManagedHostAgentHookState
  enabled?: boolean
  statuses?: RemoteAgentHookInstallStatus[]
  detail?: string
}

export type AgentHooksStatusResult = {
  enabled: boolean
  statuses: RemoteAgentHookInstallStatus[]
  managedHosts?: ManagedHostAgentHookStatus[]
}

// Reserve version bumps for wire changes. Endpoint files are additive; no durable pre-rollout v1 fleet needs distinguishing, and Cursor scripts rewrite on install. Mismatches warn about stale scripts.
export const ORCA_HOOK_PROTOCOL_VERSION = '1' as const

// Why: absence means the listener predates raw-JSON metadata headers, so managed scripts must keep using form posts.
export const ORCA_HOOK_RAW_JSON_TRANSPORT = 'raw-json-v1' as const
