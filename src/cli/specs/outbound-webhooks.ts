import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const OUTBOUND_WEBHOOK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['outbound-webhook', 'register'],
    summary: 'Register an outbound webhook for Orca agent lifecycle events',
    usage:
      'orca outbound-webhook register --url <url> --events <csv> [--name <name>] [--secret <whsec_...> | --secret-stdin] [--operation-id <id>] [--execution-host <hostId>] [--workspace <wt2|host|folder-id>] [--session <id>] [--dispatch <id>] [--agent <id>] [--disabled] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'url',
      'events',
      'name',
      'secret',
      'secret-stdin',
      'operation-id',
      'execution-host',
      'workspace',
      'session',
      'dispatch',
      'agent',
      'disabled'
    ],
    booleanFlags: ['disabled', 'secret-stdin'],
    notes: [
      'Validates the destination URL and signs deliveries using Standard Webhooks HMAC-SHA256 headers.',
      'Requires public HTTPS unless private destinations are explicitly enabled on the Orca host.',
      'Filter flags match exact event fields: --execution-host (e.g. local, ssh:<id>, runtime:<id>), --workspace (opaque wt2:<host>:<instance>, <host>|folder:<id>, or folder:<id> from `orca worktree list --json`), --session (Orca conversation ID), --dispatch, and --agent.',
      'For folder workspaces that share an ID across hosts, pass --execution-host or a host-qualified <host>|folder:<id> workspace filter to isolate a single host.',
      'Use --secret-stdin to keep custom signing secrets out of shell history and process arguments; generated secrets are printed once.',
      'Pass --operation-id to make registration retries idempotent after a timeout.'
    ]
  },
  {
    path: ['outbound-webhook', 'list'],
    summary: 'List registered outbound agent-event webhooks',
    usage: 'orca outbound-webhook list [--active-only] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'active-only'],
    booleanFlags: ['active-only']
  },
  {
    path: ['outbound-webhook', 'update'],
    summary: 'Update an outbound webhook subscription (events, filters, enabled state, or secret)',
    usage:
      'orca outbound-webhook update --id <webhookId> [--name <name> | --clear-name] [--events <csv>] [--execution-host <hostId>] [--workspace <id>] [--session <id>] [--dispatch <id>] [--agent <id>] [--clear-filters] [--enable | --disable] [--secret <whsec_...> | --secret-stdin | --rotate-secret] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'name',
      'clear-name',
      'events',
      'execution-host',
      'workspace',
      'session',
      'dispatch',
      'agent',
      'clear-filters',
      'enable',
      'disable',
      'secret',
      'secret-stdin',
      'rotate-secret'
    ],
    booleanFlags: [
      'clear-name',
      'clear-filters',
      'enable',
      'disable',
      'secret-stdin',
      'rotate-secret'
    ],
    notes: [
      'Passing any filter flag replaces the subscription filter set; use --clear-filters to remove all filters explicitly.',
      'Subscriptions paused due to device revocation cannot be re-enabled in place; delete and register a new subscription.'
    ]
  },
  {
    path: ['outbound-webhook', 'delete'],
    destructive: true,
    summary: 'Delete an outbound webhook subscription and cancel pending retries',
    usage: 'orca outbound-webhook delete --id <webhookId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id']
  },
  {
    path: ['outbound-webhook', 'test'],
    summary: 'Send a synthetic signed test event to an existing outbound webhook',
    usage: 'orca outbound-webhook test --id <webhookId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id']
  }
]
