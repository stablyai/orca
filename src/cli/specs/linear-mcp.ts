import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const LINEAR_MCP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['linear', 'save-issue'],
    summary: 'Create or update a Linear issue',
    usage:
      'orca linear save-issue [<id>] [--current] [--team <key|id>] [--title <title>] [--description <text> | --body-file <path|->] [--state <state>] [--assignee me|<user>|null] [--priority none|low|medium|high|urgent] [--estimate <number>|null] [--due-date <yyyy-mm-dd>|null] [--label <label>...] [--project <project>|null] [--parent-id <issue>|null] [--write-id <uuid>] [--workspace <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'current',
      'team',
      'title',
      'description',
      'body',
      'body-file',
      'state',
      'assignee',
      'priority',
      'estimate',
      'due-date',
      'label',
      'project',
      'parent-id',
      'write-id',
      'workspace',
      'id'
    ],
    positionalArgs: ['id'],
    repeatableFlags: ['label'],
    examples: [
      'orca linear save-issue --team ENG --title "Fix auth" --priority high --json',
      'orca linear save-issue ENG-123 --title "Fix OAuth callback" --assignee me --json',
      'orca linear save-issue --current --project null --due-date null --json'
    ],
    notes: [
      'Without <id> or --current, creates an issue and requires --team and --title.',
      'Labels replace the complete label set, matching Linear MCP save_issue semantics.',
      'Use the literal null to clear assignee, estimate, due date, project, or parent.'
    ]
  },
  {
    path: ['linear', 'list-issues'],
    summary: 'List Linear issues with MCP-compatible filters',
    usage:
      'orca linear list-issues [--team <team>] [--cycle <cycle>] [--label <label>] [--limit <n>] [--query <text>] [--state <state>] [--cursor <cursor>] [--order-by createdAt|updatedAt] [--project <project>] [--release <release>] [--assignee <user|me|null>] [--delegate <user|me|null>] [--parent-id <issue|null>] [--priority <0-4>] [--created-at <datetime|duration>] [--updated-at <datetime|duration>] [--include-archived] [--relations] [--workspace <id>|all] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'team',
      'cycle',
      'label',
      'limit',
      'query',
      'state',
      'cursor',
      'order-by',
      'project',
      'release',
      'assignee',
      'delegate',
      'parent-id',
      'priority',
      'created-at',
      'updated-at',
      'include-archived',
      'relations',
      'workspace'
    ],
    examples: [
      'orca linear list-issues --team ENG --state started --assignee me --json',
      'orca linear list-issues --query auth --updated-at -P7D --json',
      'orca linear list-issues --assignee me --priority 1 --limit 100 --json',
      'orca linear list-issues --project Launch --relations --json',
      'orca linear list-issues --cursor <cursor> --json'
    ],
    notes: [
      'Omitting --limit returns every match (result.meta.limit is null); --limit <n> caps the read.',
      '--state takes a state name or type, or open for any state not done or canceled.',
      'JSON sets result.truncated when a cap held results back; text prints truncated: showing N.',
      'Reuse --cursor from the previous page. Issued cursors bind the workspace; raw Linear cursors still need --workspace.',
      '--priority is 0=none, 1=urgent, 2=high, 3=medium, 4=low. JSON includes priorityLabel on each issue.',
      '--relations adds relations and relationsMeta to each issue, up to 8 links in each direction. When relationsMeta.hasMore is true, read that issue with orca linear issue <id> --workspace <workspaceId> --relations --json.',
      'Pass --relations again with every --cursor page.'
    ]
  },
  {
    path: ['linear', 'relation', 'add'],
    summary: 'Add a Linear issue relation',
    usage:
      'orca linear relation add [<id>] [--current] --related <issue> --type blocks|blocked-by|related|duplicate-of [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'related', 'type', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca linear relation add ENG-1 --related ENG-2 --type blocks --json',
      'orca linear relation add --current --related ENG-2 --type blocked-by --json'
    ]
  },
  {
    path: ['linear', 'relation', 'remove'],
    destructive: true,
    aliases: [['linear', 'relation', 'rm']],
    summary: 'Remove a Linear issue relation',
    usage:
      'orca linear relation remove [<id>] [--current] --related <issue> --type blocks|blocked-by|related|duplicate-of [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'current', 'related', 'type', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: ['orca linear relation remove ENG-1 --related ENG-2 --type related --json']
  },
  {
    path: ['linear', 'view', 'list'],
    summary: 'List Linear custom views',
    usage:
      'orca linear view list [--model issue|project|all] [--limit <n>] [--workspace <id>|all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'model', 'limit', 'workspace'],
    examples: [
      'orca linear view list --json',
      'orca linear view list --model issue --workspace all --json'
    ],
    notes: [
      'Defaults to --model all (issue and project custom views); pass --model issue or --model project to narrow.',
      'Returns the most recently updated views, up to 50 (the RPC cap); result.truncated is true if more exist.',
      'Pass --workspace all to list custom views across every connected Linear workspace.'
    ]
  },
  {
    path: ['linear', 'view', 'show'],
    summary: 'Show details for a Linear custom view',
    usage: 'orca linear view show <id|url> [--model issue|project] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'model', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca linear view show 923e0ba3-43e8-4c3e-ba7c-086dbdc554ce --json',
      'orca linear view show https://linear.app/acme/view/release-blockers-b2d9e46c90d1 --json'
    ],
    notes: [
      'Accepts a custom view UUID, slug, or https://linear.app/<org>/view/<id-or-slug> URL.',
      'A URL picks the connected workspace by its organization; otherwise pass --workspace <id> when several are connected.'
    ]
  },
  {
    path: ['linear', 'view', 'issues'],
    summary: 'List issues in a Linear custom view',
    usage: 'orca linear view issues <id|url> [--limit <n>] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca linear view issues https://linear.app/acme/view/923e0ba3-43e8-4c3e-ba7c-086dbdc554ce --json',
      'orca linear view issues 923e0ba3-43e8-4c3e-ba7c-086dbdc554ce --limit 50 --json'
    ],
    notes: [
      'Accepts a custom view UUID, slug, or https://linear.app/<org>/view/<id-or-slug> URL.',
      'Omitting --limit returns up to 216 issues (the RPC cap); result.truncated is true if more exist.'
    ]
  },
  {
    path: ['linear', 'view', 'projects'],
    summary: 'List projects in a Linear custom view',
    usage: 'orca linear view projects <id|url> [--limit <n>] [--workspace <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'workspace', 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca linear view projects https://linear.app/acme/view/923e0ba3-43e8-4c3e-ba7c-086dbdc554ce --json'
    ],
    notes: [
      'Accepts a custom view UUID, slug, or https://linear.app/<org>/view/<id-or-slug> URL.',
      'Returns up to 50 projects (the RPC cap); result.truncated is true if more exist.'
    ]
  }
]
