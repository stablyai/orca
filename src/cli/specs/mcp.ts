import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const APPROVAL_NOTE =
  'The first call changes nothing: it shows what would change and ends with approval_required (exit code 3). Run the same command again with the --approve <code> it prints. The code stops mistakes; it is not a lock, since any program running as you can repeat the call.'

const MORE_THAN_ONE_NOTE =
  'More than one is refused, and the answer repeats at most the name of an unknown flag or the value of --environment.'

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
    path: ['mcp', 'add'],
    summary: 'Add an MCP server that later agent sessions on the selected host start or contact',
    rootHelp: {
      section: 'MCP servers',
      summary: 'Add an MCP server for every agent; asks for approval first'
    },
    usage:
      'orca mcp add (<url|command> | --file <path|->) [--name <name>] [--projects <a,b>] [--agents-off <a,b>] [--approve <code>] [--json]',
    allowedFlags: [
      ...CLI_GLOBAL_FLAGS,
      'source',
      'file',
      'name',
      'projects',
      'agents-off',
      'approve'
    ],
    positionalArgs: ['source'],
    // The command itself refuses more than one: the general refusal repeats them, a key included.
    variadicPositional: true,
    notes: [
      APPROVAL_NOTE,
      'The code covers the names, the start command and its arguments or the address, the projects, the agents and the names of keys. It does not cover the values of named keys. An environment variable such as NODE_OPTIONS can steer what runs, so look at the names before you approve.',
      'A code works only on the host that gave it. A script makes both calls for each host: the first with --json gives the code in error.data.approvalFingerprint, the second passes it to --approve.',
      `Give a start command as one argument in quotes. ${MORE_THAN_ONE_NOTE}`,
      'Give keys only with --file, or --file - for stdin: an mcpServers block, or anything else Settings → MCP servers takes. A header, an environment value, a ? in an address or an argument that looks like a key is refused on the command line. No header or environment value is printed; a key in an argument is hidden only if it looks like one.',
      'All projects and agents get the server unless --projects (names or ids from `orca repo list`, or folder:<id>) or --agents-off names some. A name that is taken is refused.',
      'Sign in to a server that needs it in Orca, in Settings → MCP servers. Terminals of Grok, Cursor, Droid and Antigravity get a server only once you allow Orca there to use their own MCP file.',
      'A file is refused whole when Orca can’t add one of its servers as written.'
    ],
    examples: [
      'orca mcp add "npx -y @acme/docs-mcp" --name docs --projects website',
      'orca mcp add --file server.json --environment build-box --json'
    ]
  },
  {
    path: ['mcp', 'remove'],
    aliases: [['mcp', 'rm']],
    destructive: true,
    summary: 'Remove an MCP server from the selected host, with its saved keys and sign-in',
    rootHelp: {
      section: 'MCP servers',
      summary: 'Remove an MCP server; asks for approval first'
    },
    usage: 'orca mcp remove <name|id> [--approve <code>] [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'name', 'approve'],
    positionalArgs: ['name'],
    variadicPositional: true,
    notes: [
      APPROVAL_NOTE,
      `Give one name or id, in quotes if it has spaces. ${MORE_THAN_ONE_NOTE}`,
      'There is no undo. The code belongs to the server as it stands: after any change to it, or once it is removed, the code no longer works.',
      'A server that a plugin adds goes only with the plugin.'
    ],
    examples: ['orca mcp remove docs']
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
