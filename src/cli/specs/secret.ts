import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const SECRET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['secret', 'request'],
    summary: 'Ask your owner for a secret on a masked card in Orca, without it entering the chat',
    usage:
      'orca secret request --name <NAME> --why <text> [--scope project|bot|once | --verify] [--project <id>] [--timeout <seconds>] [--json] [-- <command> [args...]]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'why', 'scope', 'verify', 'project', 'timeout'],
    valueFlags: ['name', 'why', 'scope', 'project', 'timeout'],
    booleanFlags: ['verify'],
    examples: [
      'orca secret request --name NPM_TOKEN --why "Publish acme-web to the registry" -- npm publish',
      'orca secret request --name DEPLOY_KEY --why "One deploy to ci-pool" --scope once',
      'orca secret request --name BACKUP_PASSPHRASE --verify --why "Check you still know the backup passphrase"'
    ],
    notes: [
      'Prints only "<NAME> provided", "<NAME> declined" or "<NAME> expired"; the value never appears in this command\'s output.',
      'With `-- <command>`, runs the command with <NAME> in its environment and replaces the value in its output.',
      'Without a command, prints `file:` with a private file holding the value; Orca tries to delete it after 10 minutes. Read it into the command that needs it, never print it, and delete it when done.',
      "--scope project (default) keeps the value as a secret of this workspace's project, given to its terminals and agents from then on. --scope bot keeps it in the project the asking bot is in when it asks, which the card names; the bot itself is granted nothing. Either way it replaces a project secret of the same name. Bot turns never get project secrets: a bot asks again for a later command. --scope once keeps no project secret; the host holds the value in memory until Orca restarts, only to mask it in output.",
      '--verify compares the answer with the value `orca secret set --name <NAME>` sealed on the host and prints only "<NAME> matched (tries: n)", "<NAME> mismatched (tries: 3)", "<NAME> declined" or "<NAME> expired". Nothing is saved or handed over; up to 3 tries.',
      'Treat mismatched like declined: stop and change nothing.'
    ]
  },
  {
    path: ['secret', 'set'],
    summary:
      'Have your owner seal a value on a masked card, for `orca secret request --verify` to check answers against',
    usage: 'orca secret set --name <NAME> [--why <text>] [--timeout <seconds>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'why', 'timeout'],
    valueFlags: ['name', 'why', 'timeout'],
    examples: ['orca secret set --name BACKUP_PASSPHRASE'],
    notes: [
      'The value is typed on the same masked card as a request and sealed with the host key store on the host this command reaches; it never reaches this command or the chat.',
      'Prints only "<NAME> set", "<NAME> declined" or "<NAME> expired". A new value replaces one set before.'
    ]
  }
]
