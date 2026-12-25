import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import {
  runClaudeListing,
  type ClaudeModelCatalogProbeDeps
} from '../model-catalog/claude-model-catalog-probe'
import { ClaudeSlashCommandCatalog } from './claude-slash-command-catalog'
import { readClaudeControlResponses } from '../sdk-transport/claude-control-responses'
import {
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  CLAUDE_MCP_CONFIG_FLAG,
  type ClaudeCliFlagSupport,
  type ClaudeCliLaunch
} from '../cli-capabilities/claude-cli-flag-support'
import {
  CLAUDE_CLIENT_COMPOSED_MCP_SKILLS_FLAG,
  type ClaudeAtRestMcpPolicyInputs
} from './claude-at-rest-mcp-skills'

const REQUEST_ID = 'orca-command-discovery'
const SETTINGS_REQUEST_ID = 'orca-command-settings'

// initialize lists commands/account and get_settings reads managed policy without spending an API turn.
const CLAUDE_COMMAND_LIST_STDIN =
  `${JSON.stringify({
    type: 'control_request',
    request_id: REQUEST_ID,
    request: { subtype: 'initialize' }
  })}\n` +
  `${JSON.stringify({
    type: 'control_request',
    request_id: SETTINGS_REQUEST_ID,
    request: { subtype: 'get_settings' }
  })}\n`

export type ClaudeCommandCatalogProbeOutput = {
  commands: AgentSessionSlashCommand[]
  mcpPolicy?: ClaudeAtRestMcpPolicyInputs
}

export type ClaudeCommandCatalogProbeResult =
  | AgentSessionSlashCommand[]
  | ClaudeCommandCatalogProbeOutput

export type ClaudeCommandCatalogProbe = (request: {
  cwd: string
  accountHomePath: string
  signal?: AbortSignal
  isCurrent?: () => boolean
  /** The chat's discovery flags, so the list matches what its launch would load. */
  discovery?: (launch: ClaudeCliLaunch) => Promise<readonly string[]>
}) => Promise<ClaudeCommandCatalogProbeResult>

export function createClaudeCommandCatalogProbe(
  deps: ClaudeModelCatalogProbeDeps,
  cliFlags?: Pick<ClaudeCliFlagSupport, 'check'>
): ClaudeCommandCatalogProbe {
  return async ({ cwd, accountHomePath, isCurrent, signal, discovery }) => {
    let resolvedLaunch: ClaudeCliLaunch | undefined
    let strictMcpConfig = false
    const stdout = await runClaudeListing(deps, {
      accountHomePath,
      cwd,
      discovery: async (launch) => {
        resolvedLaunch = launch
        const args = (await discovery?.(launch)) ?? []
        strictMcpConfig = args.some(
          (arg) => arg === '--strict-mcp-config' || arg.startsWith('--strict-mcp-config=')
        )
        return args
      },
      stdin: CLAUDE_COMMAND_LIST_STDIN,
      site: 'claude-command-catalog-probe',
      isCurrent,
      signal
    })
    const responses = readClaudeControlResponses(stdout)
    const initialization = responses.get(REQUEST_ID)
    const commands =
      initialization === undefined
        ? undefined
        : new ClaudeSlashCommandCatalog(undefined, initialization).commands
    if (!commands?.length) {
      throw new Error('claude listed no commands')
    }
    const initRecord =
      typeof initialization === 'object' &&
      initialization !== null &&
      !Array.isArray(initialization)
        ? Object.fromEntries(Object.entries(initialization))
        : null
    const version =
      typeof initRecord?.claude_code_version === 'string' ? initRecord.claude_code_version : null
    // Read cached or in-flight flag facts only so at-rest discovery never spawns a version probe.
    const [cliSupportFact, mcpConfigFact] =
      cliFlags && resolvedLaunch
        ? await Promise.all([
            cliFlags.check(
              CLAUDE_CLIENT_COMPOSED_MCP_SKILLS_FLAG,
              resolvedLaunch,
              CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
              false
            ),
            cliFlags.check(
              CLAUDE_MCP_CONFIG_FLAG,
              resolvedLaunch,
              CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
              false
            )
          ])
        : [undefined, undefined]
    return {
      commands,
      mcpPolicy: {
        version,
        ...(cliSupportFact === 'supported' ? { cliSupportsClientComposed: true } : {}),
        ...(mcpConfigFact === 'unsupported' ? { mcpConfigRefused: true } : {}),
        ...(strictMcpConfig ? { strictMcpConfig: true } : {}),
        account: initRecord?.account ?? null,
        settings: responses.get(SETTINGS_REQUEST_ID) ?? null,
        ...(resolvedLaunch ? { env: resolvedLaunch.env } : {})
      }
    }
  }
}
