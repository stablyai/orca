import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const SECRET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['secret', 'request'],
    summary: 'Ask your owner for a secret on a masked card in Orca, without it entering the chat',
    usage:
      'orca secret request --name <NAME> --why <text> [--scope project|bot|once] [--project <id>] [--timeout <seconds>] [--json] [-- <command> [args...]]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'why', 'scope', 'project', 'timeout'],
    valueFlags: ['name', 'why', 'scope', 'project', 'timeout'],
    examples: [
      'orca secret request --name NPM_TOKEN --why "Publish acme-web to the registry" -- npm publish',
      'orca secret request --name DEPLOY_KEY --why "One deploy to ci-pool" --scope once'
    ],
    notes: [
      'Prints only "<NAME> provided", "<NAME> declined" or "<NAME> expired"; the value never appears in this command\'s output.',
      'With `-- <command>`, runs the command with <NAME> in its environment and replaces the value in its output.',
      'Without a command, prints `file:` with a private file holding the value, deleted after 10 minutes. Read it into the command that needs it; never print it.',
      "--scope project (default) keeps the value as a secret of this workspace's project, given to its terminals and agents from then on. --scope bot keeps it for the bot whose chat asks. --scope once keeps nothing."
    ]
  }
]
