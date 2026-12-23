import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const TERMINAL_SEND_COMMAND_SPEC: CommandSpec = {
  path: ['terminal', 'send'],
  summary: 'Send input to a live terminal',
  usage:
    'orca terminal send [--terminal <handle>] [--text <text>] [--enter] [--interrupt] [--wait-submit <seconds>] [--retry-request <id>] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'terminal',
    'text',
    'enter',
    'interrupt',
    'wait-submit',
    'retry-request'
  ],
  examples: ['orca terminal send --terminal term_123 --text "npm test" --enter --json'],
  notes: [
    'For shells, dev servers, REPLs and your own pane. To message another agent, use orca orchestration send; never type into its input.',
    "Without --enter, --text is written to the PTY verbatim, so control bytes pass through (Bash/Zsh: --text $'\\x1b' for Escape, $'\\x15' for Ctrl+U).",
    'With --enter and without --interrupt, a prompt to a recognized running agent is bracketed-pasted and embedded Escape bytes are made inert.',
    'agent_prompt_blocked means the agent shows a permission or trust menu. Only a person may answer it: tell the user, and never answer it for another agent.',
    "A text-plus-Enter prompt is refused with refusedReason pending-input while the agent's composer holds other unsent text, returned as pendingInput. Nothing is sent; wait for that text to be sent or cleared.",
    'For a text-plus-Enter agent prompt, the result separates input acceptance from observed submission and turn start: stage input_accepted, then turn_started once the turn is proven.',
    'Without --wait-submit nothing is observed, so a result that stops at input_accepted is expected. Its warning means unproven, not failed; do not send again.',
    '--wait-submit only observes the accepted prompt for the requested duration; timeout returns the queued/input-accepted receipt and never resends.',
    'After an ambiguous transport failure, reissue the exact command with the reported --retry-request ID. The ID is bound to the prompt payload and exact terminal process incarnation.',
    'Older hosts accept the legacy raw input but report provider old-host and do not offer idempotent retry or submission observation: --wait-submit and --retry-request are refused there before any input is sent.'
  ]
}
