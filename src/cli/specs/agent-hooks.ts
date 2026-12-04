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
    summary: 'Show the hook install question for an agent, if Orca has one to ask',
    usage: 'orca agent hooks question --agent <id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent'],
    notes: [
      'At a terminal the question is asked there and no answer means Not now. Otherwise, and with --json, the question is printed with the command for each choice so an agent can ask its user.'
    ],
    examples: ['orca agent hooks question --agent claude --json']
  },
  {
    path: ['agent', 'hooks', 'answer'],
    hidden: true,
    summary: "Record the user's answer to the hook install question",
    usage:
      'orca agent hooks answer --agent <id> --choice install|install-all|not-now|dont-ask-again [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'agent', 'choice'],
    notes: ['Run only with the choice the user gave; never choose for them.'],
    examples: ['orca agent hooks answer --agent claude --choice install']
  }
]

export const AGENT_HOOK_COMMAND_SPECS: CommandSpec[] = [
  ...AGENT_HOOK_BASE_COMMAND_SPECS,
  ...(AGENT_HOOK_CONSENT_ACTIVE ? AGENT_HOOK_CONSENT_COMMAND_SPECS : [])
]
