import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import {
  runClaudeListing,
  type ClaudeModelCatalogProbeDeps
} from '../model-catalog/claude-model-catalog-probe'
import { ClaudeSlashCommandCatalog } from './claude-slash-command-catalog'
import { readClaudeControlResponses } from '../sdk-transport/claude-control-responses'
import type { ClaudeCliLaunch } from '../cli-capabilities/claude-cli-flag-support'
import { claudeUserPromptServers } from './claude-user-mcp-prompts'
import { record } from '../../mcp-skills/mcp-skill-entries'

const MCP_ID = 'orca-user-prompts'
const REQUEST_ID = 'orca-command-discovery'

// initialize lists the live chat command surface without spending an API turn.
const CLAUDE_COMMAND_LIST_STDIN = `${JSON.stringify({
  type: 'control_request',
  request_id: REQUEST_ID,
  request: { subtype: 'initialize' }
})}\n`

export type ClaudeCommandCatalogProbe = (request: {
  cwd: string
  accountHomePath: string
  signal?: AbortSignal
  isCurrent?: () => boolean
  /** The chat's discovery flags, so the list matches what its launch would load. */
  discovery?: (launch: ClaudeCliLaunch) => Promise<readonly string[]>
  /** Whether this listing may contact the user's MCP servers. */
  mayContactMcpServers?: () => boolean
}) => Promise<AgentSessionSlashCommand[]>

export function createClaudeCommandCatalogProbe(
  deps: ClaudeModelCatalogProbeDeps
): ClaudeCommandCatalogProbe {
  return async ({ cwd, accountHomePath, isCurrent, signal, discovery, mayContactMcpServers }) => {
    let sentServers = false
    const stdout = await runClaudeListing(deps, {
      accountHomePath,
      cwd,
      ...(discovery ? { discovery } : {}),
      stdin: CLAUDE_COMMAND_LIST_STDIN,
      partialOutput: {
        ready: (output) => readClaudeControlResponses(output).has(REQUEST_ID),
        timeoutMs: 3000
      },
      strictMcpInput: async (env, args) => {
        if (
          !mayContactMcpServers?.() ||
          args.some((arg) => /^--(?:strict-mcp-config|mcp-config)(?:=|$)/.test(arg))
        ) {
          return ''
        }
        const deadline = AbortSignal.timeout(1000)
        const servers = await waitForPromiseWithSignal(
          claudeUserPromptServers(cwd, env),
          signal ? AbortSignal.any([signal, deadline]) : deadline
        ).catch(() => ({}))
        if (!Object.keys(servers).length) {
          return ''
        }
        sentServers = true
        const request = { subtype: 'mcp_set_servers', servers }
        return `${JSON.stringify({ type: 'control_request', request_id: MCP_ID, request })}\n`
      },
      site: 'claude-command-catalog-probe',
      isCurrent,
      signal
    }).catch((error: unknown) => {
      signal?.throwIfAborted()
      // A CLI failure can echo the request, including credentials, in stderr or failedExit.
      if (sentServers) {
        throw new Error('Claude command discovery failed while listing MCP prompts')
      }
      throw error
    })
    const commands = readInitializeCommands(stdout)
    if (!commands?.length) {
      throw new Error('claude listed no commands')
    }
    return commands
  }
}

function readInitializeCommands(stdout: string): AgentSessionSlashCommand[] | undefined {
  let changed: unknown[] | undefined
  const responses = readClaudeControlResponses(stdout, undefined, (commands) => {
    changed = commands
  })
  const initialization = responses.get(REQUEST_ID)
  const added = record(responses.get(MCP_ID))?.added
  if (changed && Array.isArray(added) && added.length) {
    return new ClaudeSlashCommandCatalog(undefined, { commands: changed }, new Set(added)).commands
  }
  return new ClaudeSlashCommandCatalog(undefined, initialization).commands
}
