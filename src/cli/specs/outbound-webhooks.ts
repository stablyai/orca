import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const OUTBOUND_WEBHOOK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['outbound-webhook', 'register'],
    summary: 'Register an outbound webhook for Orca agent lifecycle events',
    usage:
      'orca outbound-webhook register --url <url> --events <csv> [--name <name>] [--secret <whsec_...>] [--workspace <id>] [--session <id>] [--dispatch <id>] [--agent <id>] [--disabled] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'url',
      'events',
      'name',
      'secret',
      'workspace',
      'session',
      'dispatch',
      'agent',
      'disabled'
    ],
    booleanFlags: ['disabled'],
    notes: [
      'Validates the destination URL and signs deliveries using Standard Webhooks HMAC-SHA256 headers.',
      'Requires public HTTPS unless private destinations are explicitly enabled on the Orca host.'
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
      'orca outbound-webhook update --id <webhookId> [--name <name>] [--events <csv>] [--enable | --disable] [--rotate-secret] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'name', 'events', 'enable', 'disable', 'rotate-secret'],
    booleanFlags: ['enable', 'disable', 'rotate-secret']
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
