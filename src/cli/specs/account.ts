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
    path: ['account', 'profile', 'add'],
    summary: 'Save an endpoint profile (API base URL and key) on this Orca host',
    usage:
      'orca account profile add (--preset <id> | --protocol openai|anthropic --base-url <url> --label <name>) --api-key-stdin [--label <name>] [--agent claude|qwen-code|pi]... [--json] < key-file',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'preset',
      'protocol',
      'base-url',
      'label',
      'agent',
      'api-key-stdin'
    ],
    repeatableFlags: ['agent'],
    booleanFlags: ['api-key-stdin'],
    notes: [
      'Reads the key from stdin so it never lands in shell history or a process list. The host seals it; replies show only a hint like sk-…a1b2.',
      'Presets are <vendor>-openai or <vendor>-anthropic for qwencloud-token-plan-intl, openrouter, deepseek, moonshot, minimax, together and fireworks, plus zai-anthropic, zai-coding-plan-openai, zai-api-openai and groq-openai. A preset sets the protocol, base URL, label and agents; --label and --agent override the last two.',
      'The base URL must be https (http is allowed for localhost). --agent names the agents allowed to use the profile and can be repeated.',
      'Saving a profile does not change how agents launch.'
    ],
    examples: [
      'printf %s "$QWEN_TOKEN_PLAN_KEY" | orca account profile add --preset qwencloud-token-plan-intl-openai --api-key-stdin',
      'printf %s "$OPENROUTER_API_KEY" | orca account profile add --preset openrouter-anthropic --api-key-stdin',
      'printf %s "$KEY" | orca account profile add --protocol anthropic --base-url https://llm.example.com/anthropic --label Gateway --agent claude --api-key-stdin'
    ]
  },
  {
    path: ['account', 'profile', 'list'],
    summary: 'List endpoint profiles saved on this Orca host',
    usage: 'orca account profile list [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: ['Shows ids for `orca account profile rm`. Keys are never shown, only a hint.'],
    examples: ['orca account profile list --json']
  },
  {
    path: ['account', 'profile', 'rm'],
    aliases: [['account', 'profile', 'remove']],
    destructive: true,
    summary: 'Remove an endpoint profile and its saved key',
    usage: 'orca account profile rm <id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: ['orca account profile rm 3f2c1a9e-0000-4000-8000-000000000000']
  },
  {
    path: ['account', 'profile', 'select'],
    summary: 'Choose the endpoint profile an agent uses for new sessions on this Orca host',
    usage:
      'orca account profile select --agent claude|qwen-code|pi --profile <id|label|system> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'profile'],
    notes: [
      '--profile takes an id or label from `orca account profile list`, or `system` to return the agent to its own configuration.',
      'The profile must list the agent. New sessions use it; running ones keep what they started with. Claude Code runs on Anthropic-compatible profiles; Qwen Code and Pi on OpenAI-compatible ones. Pi uses a profile in chats only, not in terminals.',
      'Automations and bots skip a profile unless it was opened to them with `orca account profile set --allow-automations yes`.'
    ],
    examples: [
      'orca account profile select --agent claude --profile "QwenCloud Token Plan (Anthropic-compatible)"',
      'orca account profile select --agent qwen-code --profile "QwenCloud Token Plan (OpenAI-compatible)"',
      'orca account profile select --agent pi --profile "OpenRouter (OpenAI-compatible)"',
      'orca account profile select --agent qwen-code --profile system'
    ]
  },
  {
    path: ['account', 'profile', 'test'],
    summary: 'Check that an endpoint profile answers and list its models',
    usage: 'orca account profile test <id|label> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      'Asks the endpoint for its model list with the saved key; the list is kept for `orca account profile set --default-model`.'
    ],
    examples: ['orca account profile test Plan']
  },
  {
    path: ['account', 'profile', 'set'],
    summary: 'Set the default model or automation access of an endpoint profile',
    usage:
      'orca account profile set <id|label> [--default-model <model|none>] [--allow-automations yes|no] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id', 'default-model', 'allow-automations'],
    positionalArgs: ['id'],
    notes: [
      '--default-model must be one of the models `orca account profile test` or Settings > AI Provider Accounts last listed; it is sent to the agent as its model. `none` clears it.',
      'QwenCloud Token Plan is for interactive coding tools, so automations and bots skip a profile unless --allow-automations yes.'
    ],
    examples: ['orca account profile set Plan --default-model qwen3-coder-plus']
  }
]
