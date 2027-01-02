import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'

// Terminal login lets headless hosts manage accounts without the desktop login UI.
export const ACCOUNT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['account', 'add'],
    summary: 'Add a managed agent account by signing in on this Orca host',
    rootHelp: { section: 'Accounts', summary: 'Add a managed agent account on this Orca host' },
    usage:
      'orca account add [--agent claude|codex|opencode|devin|muse] [--label <name>] [--integration <id>] [--method <id>] [--answer <key=value>]... [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'label', 'integration', 'method', 'answer'],
    repeatableFlags: ['answer'],
    notes: [
      'Runs the agent login (`claude login` / `codex login`) in this terminal, then registers the account with the local Orca runtime.',
      'Codex uses device authorization so the browser can complete sign-in from a different machine.',
      'OpenCode 2 uses `opencode auth login --standalone` in private XDG directories. Devin uses `devin auth login --force-manual-token-flow`.',
      'Use --integration <id> to skip the OpenCode integration picker; --label names the saved OpenCode, Devin, or Muse profile.',
      'Use --method <id> and repeated --answer <key=value> to pass OpenCode its login method and form answers, so sign-in can finish without an interactive terminal.',
      'Antigravity accounts are saved from the current `agy` login in Orca Settings > AI Provider Accounts.',
      'OpenCode, Devin, and Muse profiles apply to new explicit host agent launches. Direct SSH relay and Windows-hosted WSL selection are not supported; run the command on a headless Orca runtime on that host.',
      'Sign in with the account you want to add (e.g. use a private/incognito browser window for a second account).',
      '--agent defaults to claude. Requires the Orca runtime to be running on this machine.'
    ],
    examples: [
      'orca account add',
      'orca account add --agent codex',
      'orca account add --agent opencode --integration github-copilot --method <id> --answer <key=value>'
    ]
  },
  {
    path: ['account', 'list'],
    summary: 'List managed agent accounts on this Orca host',
    rootHelp: { section: 'Accounts' },
    usage: 'orca account list [--agent claude|codex|opencode|devin|muse|antigravity] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent'],
    notes: [
      "Lists the accounts on this machine with the ids `orca account select` and `orca account rm` accept. `system` is the provider's own sign-in outside Orca.",
      '`--environment` / `--pairing-code` are rejected rather than ignored; run it on the host whose accounts you want to see.'
    ],
    examples: ['orca account list', 'orca account list --agent claude']
  },
  {
    path: ['account', 'select'],
    summary: 'Select the account new agent launches use on this Orca host',
    rootHelp: { section: 'Accounts', summary: 'Select the account new agent launches use' },
    usage:
      'orca account select --agent claude|codex|opencode|devin|muse|antigravity --account <id|email|label|system> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'account'],
    notes: [
      "--account takes an id, email or label from `orca account list`, or `system` for the provider's own sign-in. An email shared by several accounts is refused; pass the id.",
      'The selection applies to agents launched on this host after it, like the status-bar account switcher. Antigravity has no `system` default.'
    ],
    examples: [
      'orca account select --agent claude --account me@work.example',
      'orca account select --agent codex --account system',
      'orca account select --agent antigravity --account me@gmail.example'
    ]
  },
  {
    path: ['account', 'rm'],
    aliases: [['account', 'remove']],
    destructive: true,
    summary: 'Remove a managed agent account and its private data',
    rootHelp: { section: 'Accounts' },
    usage:
      'orca account rm --agent claude|codex|opencode|devin|muse|antigravity --account <id|email|label> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'account'],
    notes: [
      'Deletes the credentials Orca saved for that account. Close its OpenCode terminals and stop other agents first. System credentials are never removed.',
      'Conversations from OpenCode terminals on this account are deleted.',
      'For Devin and Muse, this also deletes the conversation data in its profile.',
      'OpenCode chats stop automatically and continue on another login.',
      "If only this computer's own login is left, OpenCode then saves them in this computer's own history.",
      'The Antigravity account agy is signed in to cannot be removed. Removing the selected account clears the selection, so agy launches with its own login.'
    ]
  },
  {
    path: ['account', 'worker-login', 'set'],
    summary: 'Save the login this computer hands to Claude workers it starts on paired servers',
    usage: 'orca account worker-login set --agent claude --account <id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'account'],
    notes: [
      'Run `claude setup-token` signed in as that account, then paste its token here (or pipe it on stdin). The token is long-lived and never refreshes, so a worker using it cannot sign this computer out.',
      'The token is stored encrypted on this computer and is sent only to a paired server that starts a worker on that account (`worker-start --on <server> --account <id|selected|spread>`).'
    ],
    examples: ['orca account worker-login set --agent claude --account <id>']
  },
  {
    path: ['account', 'worker-login', 'clear'],
    summary: 'Remove the worker login saved for one Claude account',
    usage: 'orca account worker-login clear --agent claude --account <id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'account'],
    notes: [
      'Workers already running keep their login until they stop; revoke the token at claude.ai to end it at once.'
    ]
  },
  {
    path: ['account', 'worker-login', 'list'],
    summary: 'Show which saved Claude accounts have a worker login',
    usage: 'orca account worker-login list [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS]
  }
]
