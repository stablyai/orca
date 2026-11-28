import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const LINEAR_PROJECT_COMMAND_SPECS: CommandSpec[] = [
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
    path: ['linear', 'project', 'create'],
    summary: 'Create a Linear project',
    usage:
      'orca linear project create --name <name> --team <key|id>... [--description <text>] [--body <text> | --body-file <path|->] [--priority none|low|medium|high|urgent] [--start-date <yyyy-mm-dd>] [--target-date <yyyy-mm-dd>] [--workspace <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'name',
      'team',
      'description',
      'body',
      'body-file',
      'priority',
      'start-date',
      'target-date',
      'workspace'
    ],
    repeatableFlags: ['team'],
    examples: [
      'orca linear project create --name "Launch" --team ENG',
      'orca linear project create --name "Q3 audit" --team ENG --team OPS --target-date 2026-09-30 --body-file - --json'
    ],
    notes: [
      'Repeat --team for a project shared by several teams; they must be in one workspace.',
      '--description is the one-line summary; --body is the project document.'
    ]
  }
]
