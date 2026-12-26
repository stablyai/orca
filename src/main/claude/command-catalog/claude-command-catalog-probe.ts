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
  /** The rows Claude lists itself, before any MCP server has answered. */
  listedEarly?: (commands: AgentSessionSlashCommand[]) => void
}) => Promise<AgentSessionSlashCommand[]>

export function createClaudeCommandCatalogProbe(
  deps: ClaudeModelCatalogProbeDeps
): ClaudeCommandCatalogProbe {
  return async ({
    cwd,
    accountHomePath,
    isCurrent,
    signal,
    discovery,
    mayContactMcpServers,
    listedEarly
  }) => {
    let sentServers: ReadonlySet<string> | undefined
    const stdout = await runClaudeListing(deps, {
      accountHomePath,
      cwd,
      ...(discovery ? { discovery } : {}),
      stdin: CLAUDE_COMMAND_LIST_STDIN,
      partialOutput: {
        ready: (output) => {
          const commands = readInitializeCommands(output)
          if (commands?.length) {
            listedEarly?.(commands)
          }
          return commands !== undefined
        },
        timeoutMs: 3000
      },
      strictMcpInput: async (env, args, login) => {
        if (
          !mayContactMcpServers?.() ||
          args.some((arg) => /^--(?:strict-mcp-config|mcp-config)(?:=|$)/.test(arg))
        ) {
          return ''
        }
        const deadline = AbortSignal.timeout(1000)
        const servers = await waitForPromiseWithSignal(
          claudeUserPromptServers(cwd, env, login),
          signal ? AbortSignal.any([signal, deadline]) : deadline
        ).catch(() => ({}))
        const names = Object.keys(servers)
        if (!names.length) {
          return ''
        }
        sentServers = new Set(names)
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
    const commands = readInitializeCommands(stdout, sentServers)
    if (!commands?.length) {
      throw new Error('claude listed no commands')
    }
    return commands
  }
}

function readInitializeCommands(
  stdout: string,
  sentServers?: ReadonlySet<string>
): AgentSessionSlashCommand[] | undefined {
  let changed: unknown[] | undefined
  const responses = readClaudeControlResponses(stdout, undefined, (commands) => {
    changed = commands
  })
  // Claude answers mcp_set_servers only after its slowest server, but announces prompts at once.
  return changed && sentServers
    ? new ClaudeSlashCommandCatalog(undefined, { commands: changed }, sentServers).commands
    : new ClaudeSlashCommandCatalog(undefined, responses.get(REQUEST_ID)).commands
}
