import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CLI_VAULT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['cli', 'list'],
    summary: 'List vaulted CLI profiles that agents may invoke without seeing their tokens',
    usage: 'orca cli list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Shows profile name, provider (aws, gh, gcloud, sentry, twilio, stripe), access mode, and daily usage.',
      'Credentials stay encrypted in Orca; run commands through `orca cli run --profile <name> -- <args...>`.'
    ],
    examples: ['orca cli list --json']
  },
  {
    path: ['cli', 'run'],
    summary: 'Run a vaulted CLI command inside Orca main without exposing tokens to the agent',
    usage: 'orca cli run --profile <name> [--cwd <dir>] [--timeout <ms>] -- <args...>',
    allowedFlags: [...GLOBAL_FLAGS, 'profile', 'cwd', 'timeout'],
    notes: [
      'Orca materializes credentials into an ephemeral private directory, runs the CLI, scrubs all token values from stdout/stderr, re-seals refreshed OAuth tokens, and shreds the temp directory.',
      'Secret-exfiltration commands (e.g. `gh auth token`, `sentry auth token`, `gcloud auth print-access-token`, `aws secretsmanager get-secret-value`) are blocked unconditionally.',
      'Read-only commands may auto-run under `allow-readonly`; mutations require user confirmation.'
    ],
    examples: [
      'orca cli run --profile acme-aws -- sts get-caller-identity',
      'orca cli run --profile acme-sentry -- issue list acme/acme-backend --limit 5'
    ]
  },
  {
    path: ['cli', 'shield-status'],
    summary: 'Report whether OS-level credential-path sandboxing (Bubblewrap / Seatbelt) is active',
    usage: 'orca cli shield-status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca cli shield-status --json']
  },
  {
    path: ['secrets', 'list'],
    summary: 'List declared project secret names and readiness (never values)',
    usage: 'orca secrets list [--project <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'project'],
    notes: [
      'Shows whether each project secret is bound and whether it is shielded (`sealed`) from agent environments.'
    ],
    examples: ['orca secrets list --json']
  },
  {
    path: ['secrets', 'run'],
    summary: 'Run a command with project secrets injected in memory by Orca (no .env file)',
    usage:
      'orca secrets run [--project <id>] [--secret <name>]... [--timeout <ms>] -- <command> [args...]',
    allowedFlags: [...GLOBAL_FLAGS, 'project', 'secret', 'timeout'],
    repeatableFlags: ['secret'],
    notes: [
      'Requires explicit user approval showing the exact command and secret names.',
      'Secrets are injected only into the child process memory (never written to .env) and scrubbed from stdout/stderr.'
    ],
    examples: ['orca secrets run -- pnpm test:e2e']
  },
  {
    path: ['sandbox', 'run'],
    summary:
      'Run a command or agent shell inside the OS Agent Secret Shield (hiding ~/.aws, ~/.config/gh, etc.)',
    usage: 'orca sandbox run -- <command> [args...]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'On Linux, wraps the command in Bubblewrap (`bwrap --unshare-pid --proc /proc`) with `--tmpfs` overlays hiding CLI credential directories, SSH/GPG keys, and Orca vaults.',
      'On macOS, wraps the command in Seatbelt (`sandbox-exec`) denying reads on those same credential paths.'
    ],
    examples: ['orca sandbox run -- claude', 'orca sandbox run -- bash']
  }
]
