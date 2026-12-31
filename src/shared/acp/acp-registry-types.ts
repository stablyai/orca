import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { CustomAcpAgentConfig } from './custom-acp-agents'

export const ACP_REGISTRY_LIST_METHOD = 'acpRegistry.list' as const
export const ACP_REGISTRY_INSTALL_METHOD = 'acpRegistry.install' as const
export const ACP_REGISTRY_REMOVE_RUNTIME_METHOD = 'acpRegistry.removeRuntime' as const
export const ACP_REGISTRY_PROBE_METHOD = 'acpRegistry.probe' as const

export type AcpRegistryProbeAuthMethod = {
  id: string
  name: string
  description?: string
  type: 'agent' | 'terminal' | 'env_var'
  command?: string
  envVarNames?: readonly string[]
  link?: string
}

export type AcpRegistryProbeResult = {
  ok: boolean
  agentName?: string
  agentVersion?: string
  authRequired?: boolean
  authMethods: readonly AcpRegistryProbeAuthMethod[]
  models: readonly { id: string; name: string }[]
  slashCommandCount: number
  error?: string
}

export type AcpRegistryDistributionKind = 'binary' | 'npx' | 'uvx'

type AcpRegistryBinaryOption = {
  target: string
  archive: string
  cmd: string
  args: readonly string[]
  env?: Readonly<Record<string, string>>
  sha256?: string
}

type AcpRegistryPackageOption = {
  package: string
  args: readonly string[]
  env?: Readonly<Record<string, string>>
}

export type AcpRegistryCatalogEntry = {
  id: string
  name: string
  version: string
  description: string
  repository?: string
  website?: string
  icon?: string
  /** Built-in Orca agent id when Orca already ships a first-class integration for this entry. */
  builtInAgent?: TuiAgent
  binary?: AcpRegistryBinaryOption
  npx?: AcpRegistryPackageOption
  uvx?: AcpRegistryPackageOption
}

export type AcpRegistryCatalogResult = {
  target: string | null
  agents: AcpRegistryCatalogEntry[]
}

export type AcpRegistryInstallResult = {
  agent: CustomAcpAgentConfig
  installedPath?: string
}

/** Official ACP Registry IDs that Orca already ships as first-class built-in ACP agents.
 *  `claude-acp` and `codex-acp` are intentionally installable alongside Orca's native Claude/Codex. */
export const BUILT_IN_ACP_REGISTRY_AGENTS: Readonly<Record<string, TuiAgent>> = {
  'antigravity-acp': 'antigravity',
  auggie: 'aug',
  cline: 'cline',
  'codebuddy-code': 'codebuddy',
  cursor: 'cursor',
  devin: 'devin',
  'factory-droid': 'droid',
  'github-copilot-cli': 'copilot',
  goose: 'goose',
  'grok-build': 'grok',
  kilo: 'kilo',
  kimi: 'kimi',
  'kimi-code': 'kimi',
  kiro: 'kiro',
  'mistral-vibe': 'mistral-vibe',
  opencode: 'opencode',
  'opencode-v2': 'opencode2',
  'qwen-code': 'qwen-code'
}

/** Preferred distribution for a registry entry on this host (verified binary > npx > uvx > sidecar binary). */
export function preferredAcpRegistryDistribution(
  entry: Pick<AcpRegistryCatalogEntry, 'binary' | 'npx' | 'uvx'>
): AcpRegistryDistributionKind | null {
  if (entry.binary?.sha256) {
    return 'binary'
  }
  if (entry.npx) {
    return 'npx'
  }
  if (entry.uvx) {
    return 'uvx'
  }
  if (entry.binary) {
    return 'binary'
  }
  return null
}

/** Human-readable launch preview for a registry entry's selected distribution. */
export function formatAcpRegistryLaunchPreview(
  entry: Pick<AcpRegistryCatalogEntry, 'binary' | 'npx' | 'uvx'>,
  distribution: AcpRegistryDistributionKind
): string {
  if (distribution === 'binary' && entry.binary) {
    const cmd = entry.binary.cmd.replace(/^\.[\\/]/, '')
    return [cmd, ...entry.binary.args].join(' ')
  }
  if (distribution === 'npx' && entry.npx) {
    return ['npx', '-y', entry.npx.package, ...entry.npx.args].join(' ')
  }
  if (distribution === 'uvx' && entry.uvx) {
    return ['uvx', entry.uvx.package, ...entry.uvx.args].join(' ')
  }
  return ''
}
