// The OpenCode servers a bot inherits from its account and launch folder, including inline config.
import { homedir } from 'node:os'
import type { BotInheritedTool } from '../../shared/bot-tools'
import { agentMcpConfigEntryDisabled } from '../../shared/mcp/agent-mcp-config-entry'
import { rawOrcaBridgeEntry } from '../../shared/mcp/agent-mcp-bridge-entry'
import {
  parseAgentMcpConfigText,
  readAgentMcpServerNames,
  valueAtKeyPath
} from '../mcp-servers/agent-configs/agent-mcp-config-read'
import {
  agentMcpServerBlocks,
  type AgentMcpConfigLocation
} from '../mcp-servers/agent-configs/agent-mcp-config-locations'

type OpenCodeHome = {
  agent: 'opencode' | 'opencode2'
  folder: string
  env?: Record<string, string>
}

type EffectiveName = { disabled: boolean; orcaOwned: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Inline config is read-only here, so JSONC is safe to accept even though launch rewrites need JSON. */
function inlineEntries(content: string | undefined): [string, EffectiveName][] {
  if (!content?.trim()) {
    return []
  }
  const parsed = parseAgentMcpConfigText(content, 'json')
  if (!parsed) {
    return []
  }
  const location: AgentMcpConfigLocation = {
    agent: 'opencode',
    path: 'OPENCODE_CONFIG_CONTENT',
    format: 'json',
    scope: 'user'
  }
  return agentMcpServerBlocks(location, parsed, () => false).flatMap((block) => {
    const servers = valueAtKeyPath(parsed, block.path)
    if (!isRecord(servers)) {
      return []
    }
    return Object.entries(servers).map(([name, raw]): [string, EffectiveName] => [
      name,
      {
        disabled:
          (block.disabledNames?.has(name) ?? false) ||
          (isRecord(raw) && agentMcpConfigEntryDisabled(raw, block.dialect)),
        orcaOwned: rawOrcaBridgeEntry(raw, block.dialect) !== null
      }
    ])
  })
}

/** Read the effective names in launch order, with inline config taking precedence over files. */
export async function readOpenCodeInheritedTools(home: OpenCodeHome): Promise<BotInheritedTool[]> {
  if (!home.env) {
    return []
  }
  const { names, bridges } = await readAgentMcpServerNames(
    'opencode',
    {
      homeDir: homedir(),
      env: home.env,
      platform: process.platform,
      forLaunch: true
    },
    { projectPath: home.folder }
  )
  const bridgeNames = new Set(bridges.map((bridge) => bridge.configName))
  const effective = new Map<string, EffectiveName>()
  for (const entry of names) {
    effective.set(entry.name, {
      disabled: entry.disabled,
      orcaOwned: bridgeNames.has(entry.name)
    })
  }
  for (const [name, entry] of inlineEntries(home.env.OPENCODE_CONFIG_CONTENT)) {
    effective.set(name, entry)
  }
  return [...effective].flatMap(([name, entry]) =>
    entry.disabled || entry.orcaOwned ? [] : [{ name }]
  )
}
