import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

export const MCP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['mcp', 'list'],
    summary: 'List the MCP servers configured in Orca on the selected host',
    rootHelp: { section: 'MCP servers' },
    usage: 'orca mcp list [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS],
    notes: [
      'JSON includes server IDs, names, transport, source plugin keys, agent exclusions and counts of explicit workspace assignments.'
    ],
    examples: ['orca mcp list --json']
  },
  {
    path: ['mcp', 'serve'],
    summary: "Offer Orca's bot tools to an agent as an MCP server over stdio",
    rootHelp: { section: 'MCP servers' },
    usage: 'orca mcp serve [--environment <selector>]',
    allowedFlags: CLI_GLOBAL_FLAGS.filter((flag) => flag !== 'json'),
    notes: [
      'An MCP client starts this command and talks to it over stdin and stdout; it runs until the client closes stdin.',
      'Tools: list_bots, and rename_bot, which changes only the display name.',
      'The tools act on the selected Orca host, with the permissions the orca CLI has there.',
      'Codex does not pass ORCA_ENVIRONMENT to the servers it starts: name a paired server with --environment, or list the variable in env_vars in its config.toml.'
    ],
    examples: [
      'claude mcp add orca -- orca mcp serve',
      'codex mcp add orca -- orca mcp serve --environment local'
    ]
  },
  {
    path: ['mcp', 'connect'],
    summary: "Run one of this host's MCP servers over stdio for an agent's own MCP config",
    usage: 'orca mcp connect <id> --agent <agent> [--workspace <id> | --outside-workspace]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id', 'agent', 'workspace', 'outside-workspace'],
    booleanFlags: ['outside-workspace'],
    positionalArgs: ['id'],
    // Orca writes it into Grok's, Cursor's and Droid's MCP files; nobody types it.
    hidden: true
  },
  {
    path: ['mcp', 'exec'],
    summary: "Start one of this host's command MCP servers with its saved environment",
    usage: 'orca mcp exec <id> --agent <agent> [--workspace <id> | --outside-workspace]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id', 'agent', 'workspace', 'outside-workspace'],
    booleanFlags: ['outside-workspace'],
    positionalArgs: ['id'],
    // Orca writes it into an agent terminal's MCP config for a server with saved env; nobody types it.
    hidden: true
  },
  {
    path: ['mcp', 'env'],
    summary: "Print a command MCP server's saved environment for a WSL terminal's wrapper",
    usage: 'orca mcp env <id> --agent <agent> [--workspace <id> | --outside-workspace]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id', 'agent', 'workspace', 'outside-workspace'],
    booleanFlags: ['outside-workspace'],
    positionalArgs: ['id'],
    // Orca's WSL wrapper reads its NUL-separated output from a pipe; nobody types it.
    hidden: true
  }
]
