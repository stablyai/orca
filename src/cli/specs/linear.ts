import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { LINEAR_MCP_COMMAND_SPECS } from './linear-mcp'

export const LINEAR_COMMAND_SPECS: CommandSpec[] = [
  ...LINEAR_MCP_COMMAND_SPECS,
  {
    path: ['linear', 'connect'],
    summary: 'Connect Linear on this Orca host with an API key read from stdin',
    usage: 'orca linear connect [--json] < key-file',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Reads the key from stdin so it never lands in shell history or a process list.',
      'Each Orca host keeps its own Linear connection. For a paired server, add it in Orca (Settings > Integrations > Linear, with that server picked in the Host menu) or run this command on the server itself.'
    ],
    examples: [
      'printf %s "$LINEAR_API_KEY" | orca linear connect',
      'printf %s "$LINEAR_API_KEY" | orca linear connect --json',
      '$env:LINEAR_API_KEY | orca linear connect'
    ]
  },
  {
    path: ['linear', 'issue'],
    summary: 'Read Linear issue context for agents',
    usage:
      'orca linear issue [<id>] [--current] [--comments] [--children] [--depth <n>] [--attachments] [--relations] [--activity] [--full] [--workspace <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'current',
      'comments',
      'children',
      'depth',
      'attachments',
      'relations',
      'activity',
      'full',
      'workspace',
      'id'
    ],
    booleanFlags: ['activity'],
    positionalArgs: ['id'],
    examples: [
      'orca linear issue ENG-123',
      'orca linear issue --current --comments',
      'orca linear issue https://linear.app/acme/issue/ENG-123 --full --json'
    ]
  },
  {
    path: ['linear', 'search'],
    summary: 'Search connected Linear workspaces',
    usage: 'orca linear search <query> [--limit <n>] [--workspace <id>|all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'workspace', 'query'],
    positionalArgs: ['query'],
    examples: ['orca linear search "auth bug"', 'orca linear search ENG --workspace all --json']
  },
  {
    path: ['linear', 'team', 'list'],
    summary: 'List connected Linear teams',
    usage: 'orca linear team list [--workspace <id>|all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'workspace'],
    examples: ['orca linear team list --workspace all --json']
  },
  {
    path: ['linear', 'team', 'members'],
    summary: 'List Linear team members',
    usage: 'orca linear team members --team <key|id> [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'team', 'workspace'],
    examples: ['orca linear team members --team ENG --json']
  },
  {
    path: ['linear', 'team', 'states'],
    summary: 'List Linear team workflow states',
    usage: 'orca linear team states --team <key|id> [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'team', 'workspace'],
    examples: ['orca linear team states --team ENG --json']
  },
  {
    path: ['linear', 'team', 'labels'],
    summary: 'List Linear team labels',
    usage: 'orca linear team labels --team <key|id> [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'team', 'workspace'],
    examples: ['orca linear team labels --team ENG --json']
  },
  {
    path: ['linear', 'project', 'list'],
    summary: 'List connected Linear projects',
    usage:
      'orca linear project list [--query <text>] [--limit <n>] [--workspace <id>|all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query', 'limit', 'workspace'],
    examples: [
      'orca linear project list --query launch --json',
      'orca linear project list --workspace all --json'
    ]
  },
  {
    path: ['linear', 'list'],
    summary: 'List Linear issues for task triage',
    usage:
      'orca linear list [--filter assigned|created|all|completed|open] [--team <key|id>] [--limit <n>] [--workspace <id>|all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'filter', 'team', 'limit', 'workspace'],
    examples: ['orca linear list --filter assigned --limit 10 --json']
  },
  {
    path: ['linear', 'status', 'set'],
    summary: 'Set a Linear issue status',
    usage: 'orca linear status set [<id>] [--current] --to <state> [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'to', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca linear status set ENG-123 --to "In Review"',
      'orca linear status set --current --to Done --json'
    ]
  },
  {
    path: ['linear', 'assignee', 'set'],
    summary: 'Assign a Linear issue',
    usage:
      'orca linear assignee set [<id>] [--current] (--me | --to-id <userId>) [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'me', 'to-id', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear assignee set --current --me --json']
  },
  {
    path: ['linear', 'assignee', 'clear'],
    summary: 'Clear a Linear issue assignee',
    usage: 'orca linear assignee clear [<id>] [--current] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear assignee clear ENG-123 --json']
  },
  {
    path: ['linear', 'priority', 'set'],
    summary: 'Set a Linear issue priority',
    usage:
      'orca linear priority set [<id>] [--current] --to none|low|medium|high|urgent [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'to', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear priority set --current --to high --json']
  },
  {
    path: ['linear', 'priority', 'clear'],
    summary: 'Clear a Linear issue priority',
    usage: 'orca linear priority clear [<id>] [--current] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear priority clear ENG-123 --json']
  },
  {
    path: ['linear', 'estimate', 'set'],
    summary: 'Set a Linear issue estimate',
    usage: 'orca linear estimate set [<id>] [--current] --to <number> [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'to', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear estimate set --current --to 3 --json']
  },
  {
    path: ['linear', 'estimate', 'clear'],
    summary: 'Clear a Linear issue estimate',
    usage: 'orca linear estimate clear [<id>] [--current] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear estimate clear ENG-123 --json']
  },
  {
    path: ['linear', 'due-date', 'set'],
    summary: 'Set a Linear issue due date',
    usage:
      'orca linear due-date set [<id>] [--current] --to <yyyy-mm-dd> [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'to', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear due-date set --current --to 2026-06-30 --json']
  },
  {
    path: ['linear', 'due-date', 'clear'],
    summary: 'Clear a Linear issue due date',
    usage: 'orca linear due-date clear [<id>] [--current] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear due-date clear ENG-123 --json']
  },
  ...(
    [
      ['add', 'Add labels to', '--current'],
      ['remove', 'Remove labels from', '--current'],
      ['set', 'Replace labels on', 'ENG-123']
    ] as const
  ).map(([verb, summary, target]) => ({
    path: ['linear', 'label', verb],
    summary: `${summary} a Linear issue`,
    usage: `orca linear label ${verb} [<id>] [--current] --label <labelId-or-exact-name>... [--workspace <id>] [--json]`,
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'label', 'workspace', 'id'],
    repeatableFlags: ['label'],
    positionalArgs: ['id'],
    examples: [`orca linear label ${verb} ${target} --label Bug --json`]
  })),
  {
    path: ['linear', 'comment', 'add'],
    summary: 'Add a comment to a Linear issue',
    usage:
      'orca linear comment add [<id>] [--current] (--body <text> | --body-file <path|->) [--reply-to <commentId>] [--write-id <uuid>] [--workspace <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'current',
      'body',
      'body-file',
      'reply-to',
      'write-id',
      'workspace',
      'id'
    ],
    positionalArgs: ['id'],
    examples: [
      'orca linear comment add ENG-123 --body "Implementation is ready for review."',
      'orca linear comment add --current --body-file <path> --json'
    ],
    notes: ['Put multiline or non-ASCII text in a UTF-8 file; --body-file - reads stdin.']
  },
  {
    path: ['linear', 'comment', 'edit'],
    summary: 'Replace the body of a Linear comment',
    usage:
      'orca linear comment edit <commentId> (--body <text> | --body-file <path|->) [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'body', 'body-file', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca linear comment edit <commentId> --body "Updated: ready for review."',
      'orca linear comment edit <commentId> --body-file <path> --json'
    ],
    notes: [
      'Comment ids come from `comment add` output or `orca linear issue <id> --comments --json`.',
      'Linear only lets a comment be edited by its author.'
    ]
  },
  {
    path: ['linear', 'comment', 'delete'],
    destructive: true,
    aliases: [['linear', 'comment', 'rm']],
    summary: 'Delete a Linear comment',
    usage: 'orca linear comment delete <commentId> [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear comment delete <commentId> --json'],
    notes: [
      'Comment ids come from `comment add` output or `orca linear issue <id> --comments --json`.'
    ]
  },
  {
    path: ['linear', 'attach'],
    summary: 'Attach a link to a Linear issue',
    usage:
      'orca linear attach [<id>] [--current] --url <url> [--title <title>] [--write-id <uuid>] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'url', 'title', 'write-id', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca linear attach ENG-123 --url https://example.com/review/123 --title "PR/MR link"',
      'orca linear attach --current --url https://example.com/review/123 --json'
    ]
  },
  {
    path: ['linear', 'create'],
    summary: 'Create a Linear issue',
    usage:
      'orca linear create --title <title> [--body <text> | --body-file <path|->] [--team <key|id>] [--project <projectId-or-exact-name>|null] [--state <stateId|exact-name>] [--assignee me|<userId>|null] [--priority none|low|medium|high|urgent] [--estimate <number>|null] [--due-date <yyyy-mm-dd>|null] [--label <labelId-or-exact-name>]... [--no-labels] [--template <templateId> | --no-default-template] [--parent <id> | --parent-current] [--write-id <uuid>] [--workspace <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'title',
      'body',
      'body-file',
      'team',
      'project',
      'state',
      'assignee',
      'priority',
      'estimate',
      'due-date',
      'label',
      'no-labels',
      'parent',
      'parent-current',
      'template',
      'no-default-template',
      'write-id',
      'workspace'
    ],
    repeatableFlags: ['label'],
    booleanFlags: ['no-labels'],
    examples: [
      'orca linear create --title "Investigate flaky login" --team ENG --project "Launch"',
      'orca linear create --title "Follow-up bug" --parent-current --body-file <path> --json'
    ],
    notes: [
      'Put multiline or non-ASCII text in a UTF-8 file; --body-file - reads stdin.',
      'The team default template is applied automatically; supplied fields override its defaults, except labels, which Linear merges with template labels. Use --template for a specific template or --no-default-template to skip it. Pass the literal null to --project, --assignee, --estimate, or --due-date to clear that field instead of inheriting the template value. Use --no-labels to create with no labels; it also skips the default template and cannot be combined with --template or --label (a blank --label value is rejected).'
    ]
  }
]
