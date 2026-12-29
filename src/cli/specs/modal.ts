import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const MODAL_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['modal', 'connect'],
    summary: 'Connect Modal on this Orca host with a token secret read from stdin',
    usage: 'orca modal connect --token-id <id> [--json] < secret-file',
    allowedFlags: [...GLOBAL_FLAGS, 'token-id'],
    notes: [
      'Create a token at modal.com/settings/tokens. The secret is read from stdin so it never lands in shell history or a process list.',
      'Orca checks the token with the `modal` command installed on this host (`modal token info`) and saves it only when Modal accepts it.',
      'Each Orca host keeps its own Modal token. For a paired server, run this command on the server itself.'
    ],
    examples: [
      'printf %s "$MODAL_TOKEN_SECRET" | orca modal connect --token-id "$MODAL_TOKEN_ID"',
      '$env:MODAL_TOKEN_SECRET | orca modal connect --token-id $env:MODAL_TOKEN_ID'
    ]
  },
  {
    path: ['modal', 'status'],
    summary: 'Show whether Modal is connected on this Orca host, and as whom',
    usage: 'orca modal status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Checks the saved token against Modal. The token secret is never printed.'],
    examples: ['orca modal status', 'orca modal status --json']
  },
  {
    path: ['modal', 'disconnect'],
    summary: 'Remove the Modal token saved on this Orca host',
    usage: 'orca modal disconnect [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Only removes the copy Orca saved; the token itself stays valid in Modal.'],
    examples: ['orca modal disconnect']
  },
  {
    path: ['modal', 'containers'],
    summary: 'List the Modal containers and Sandboxes that are running now',
    usage: 'orca modal containers [--modal-environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'modal-environment'],
    notes: [
      'Read-only: Orca never creates, stops or changes anything on Modal.',
      'Open a shell in a listed container with `modal shell <container-id>`.'
    ],
    examples: ['orca modal containers', 'orca modal containers --modal-environment main --json']
  }
]
