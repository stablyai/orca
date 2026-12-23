import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const VOICE_CALL_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['voice-call', 'ring'],
    summary: 'Ring the owner in Orca from a bot or agent with an incoming voice call',
    usage:
      'orca voice-call ring --from <name> [--title <text>] [--message <text>] [--session <id>] [--worktree <selector>] [--bot <name>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'from',
      'title',
      'message',
      'session',
      'worktree',
      'bot'
    ],
    notes: [
      'Opens the incoming-call ring UI in the owner’s Orca window. Accepting speaks the opening message and links the call to --session so voice turns persist in that chat.',
      'Only desktop Orca can show the ring UI; the call record is still visible to `orca voice-call list`.'
    ],
    examples: [
      'orca voice-call ring --from Engineering --message "Release is ready to ship" --session orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --json'
    ]
  },
  {
    path: ['voice-call', 'answer'],
    summary: 'Accept or decline a ringing incoming voice call',
    usage: 'orca voice-call answer --call <id> [--decline] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'call', 'decline', 'reason'],
    booleanFlags: ['decline'],
    notes: ['Without --decline the call is accepted and moves to active.'],
    examples: [
      'orca voice-call answer --call 0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e --json',
      'orca voice-call answer --call 0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e --decline --reason busy'
    ]
  },
  {
    path: ['voice-call', 'hangup'],
    summary: 'End an active voice call',
    usage: 'orca voice-call hangup --call <id> [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'call', 'reason'],
    examples: ['orca voice-call hangup --call 0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e --json']
  },
  {
    path: ['voice-call', 'list'],
    summary: 'List voice calls known to this Orca host',
    usage: 'orca voice-call list [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'all'],
    notes: ['Shows live calls by default; --all includes ended and declined calls.'],
    examples: ['orca voice-call list --json', 'orca voice-call list --all']
  }
]
