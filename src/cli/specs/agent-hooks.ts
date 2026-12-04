import { AGENT_HOOK_CONSENT_ACTIVE } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const AGENT_HOOK_BASE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'hooks', 'prepare-codex'],
    summary: "Prepare a WSL pane's Orca-managed Codex home before a shell launch",
    usage: 'orca agent hooks prepare-codex',
    allowedFlags: [...LOCAL_COMMAND_FLAGS]
  },
  {
    path: ['agent', 'hooks', 'status'],
    summary: 'Show whether Orca-managed agent status hooks are enabled',
    usage: 'orca agent hooks status [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['orca agent hooks status', 'orca agent hooks status --json']
  },
  {
    path: ['agent', 'hooks', 'off'],
    summary: 'Disable Orca-managed agent status hooks and remove local hook entries',
    usage: 'orca agent hooks off [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['orca agent hooks off']
  },
  {
    path: ['agent', 'hooks', 'on'],
    summary: 'Enable Orca-managed agent status hooks',
    usage: 'orca agent hooks on [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['orca agent hooks on']
  }
]

const AGENT_HOOK_CONSENT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'hooks', 'question'],
    // Never listed: the question's own output names the answer command, so help stays as it was.
    hidden: true,
    summary: 'Show the hook install question Orca has to ask, for one agent or for whole hosts',
    usage:
      'orca agent hooks question (--agent <id> | [--environment <name> | --hosts all]) [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'hosts'],
    notes: [
      'Without --agent it reads the one question a host holds for all its agents: this computer, a paired server with --environment, or all of them with `--hosts all`. The output names the exact answer command for each choice.',
      'Without --agent, exit codes: 0 means there is nothing to ask, or the question was just answered at the terminal; 10 means a question is open and unanswered. With --json, or without a terminal, it never asks, so 0 and 10 match the `open` field (false and true). With --agent it always exits 0; read the `ask` field.',
      'At a terminal the question is asked there and no answer means Not now. Not now leaves the question open although that run exits 0; read `open` with --json to check.'
    ],
    examples: [
      'orca agent hooks question --agent claude --json',
      'orca agent hooks question --hosts all --json'
    ]
  },
  {
    path: ['agent', 'hooks', 'answer'],
    hidden: true,
    summary: "Record the user's answer to the hook install question",
    usage:
      'orca agent hooks answer --choice install|install-all|not-now|dont-ask-again [--agent <id>] [--environment <name> | --hosts all] [--question <id>] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'choice', 'hosts', 'question'],
    notes: [
      'Run only with the choice the user gave; never choose for them.',
      'Use the command the question printed: its --question ids limit the answer to the questions that were shown.',
      'Safe to repeat: a host that already has an answer keeps it and says so. It exits 0 and reports each host as answered, already answered, no question, or unreachable.'
    ],
    examples: [
      'orca agent hooks answer --agent claude --choice install',
      'orca agent hooks answer --hosts all --choice not-now --question <ids>'
    ]
  }
]

export const AGENT_HOOK_COMMAND_SPECS: CommandSpec[] = [
  ...AGENT_HOOK_BASE_COMMAND_SPECS,
  ...(AGENT_HOOK_CONSENT_ACTIVE ? AGENT_HOOK_CONSENT_COMMAND_SPECS : [])
]
