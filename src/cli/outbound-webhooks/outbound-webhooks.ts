import {
  OUTBOUND_AGENT_EVENT_TYPES,
  type OutboundAgentEventType,
  type OutboundWebhookFilters,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import type { CommandHandler } from '../dispatch/dispatch'
import { readStdin } from '../arguments/flag-or-stdin-payload'
import {
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

const VALID_EVENTS = new Set<string>(OUTBOUND_AGENT_EVENT_TYPES)

function isOutboundAgentEventType(value: string): value is OutboundAgentEventType {
  return VALID_EVENTS.has(value)
}

function parseEventsCsv(raw: string): OutboundAgentEventType[] {
  const parts = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (parts.length === 0) {
    throw new RuntimeClientError('invalid_argument', '--events must list at least one event type')
  }
  const invalid = parts.filter((item) => !isOutboundAgentEventType(item))
  if (invalid.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Unknown event type(s): ${invalid.join(', ')}. Allowed: ${OUTBOUND_AGENT_EVENT_TYPES.join(', ')}`
    )
  }
  return [...new Set(parts.filter(isOutboundAgentEventType))]
}

async function resolveOptionalSecret(
  flags: Map<string, string | boolean>
): Promise<string | undefined> {
  const fromStdin = flags.get('secret-stdin') === true
  const hasSecretFlag = flags.has('secret')
  if (fromStdin && hasSecretFlag) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass either --secret or --secret-stdin, not both'
    )
  }
  if (fromStdin) {
    const payload = (await readStdin('secret')).replace(/\r?\n$/, '')
    if (payload.length === 0) {
      throw new RuntimeClientError('invalid_argument', 'Missing secret from stdin')
    }
    return payload
  }
  return getPresentStringFlag(flags, 'secret')
}

function parsePresentFilters(flags: Map<string, string | boolean>): {
  provided: boolean
  filters: OutboundWebhookFilters
} {
  const executionHostId = getPresentNonBlankStringFlag(flags, 'execution-host')
  const workspaceId = getPresentNonBlankStringFlag(flags, 'workspace')
  const sessionId = getPresentNonBlankStringFlag(flags, 'session')
  const dispatchId = getPresentNonBlankStringFlag(flags, 'dispatch')
  const agent = getPresentNonBlankStringFlag(flags, 'agent')
  const filters: OutboundWebhookFilters = {
    ...(executionHostId ? { executionHostId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(dispatchId ? { dispatchId } : {}),
    ...(agent ? { agent } : {})
  }
  return {
    provided:
      executionHostId !== undefined ||
      workspaceId !== undefined ||
      sessionId !== undefined ||
      dispatchId !== undefined ||
      agent !== undefined,
    filters
  }
}

function formatWebhookRow(hook: OutboundWebhookView): string {
  const status = hook.pausedReason
    ? `paused(${hook.pausedReason})`
    : hook.enabled
      ? 'enabled'
      : 'disabled'
  const safeId = escapeTerminalControlCharacters(hook.id, true)
  const label = hook.name ? ` "${escapeTerminalControlCharacters(hook.name, true)}"` : ''
  const safeUrl = escapeTerminalControlCharacters(hook.urlDisplay, true)
  return `${safeId}${label}  [${status}]  ${safeUrl}  events=${hook.events.join(',')}`
}

export const OUTBOUND_WEBHOOK_HANDLERS: Record<string, CommandHandler> = {
  'outbound-webhook register': async ({ client, flags, json }) => {
    const url = getRequiredStringFlag(flags, 'url').trim()
    if (!url) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --url')
    }
    const events = parseEventsCsv(getRequiredStringFlag(flags, 'events'))
    const name = getPresentNonBlankStringFlag(flags, 'name')
    const secret = await resolveOptionalSecret(flags)
    const operationId = getPresentNonBlankStringFlag(flags, 'operation-id')
    const { provided: hasFilters, filters } = parsePresentFilters(flags)
    const response = await client.call('outboundWebhooks.register', {
      url,
      events,
      ...(hasFilters ? { filters } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(secret !== undefined ? { secret } : {}),
      ...(operationId !== undefined ? { operationId } : {}),
      ...(flags.get('disabled') === true ? { enabled: false } : {})
    })
    printResult(response, json, ({ webhook, generatedSecret }) => {
      const lines = [formatWebhookRow(webhook)]
      if (generatedSecret) {
        lines.push(`Signing secret (shown once; store securely): ${generatedSecret}`)
      }
      return lines.join('\n')
    })
  },
  'outbound-webhook list': async ({ client, flags, json }) => {
    const includeDisabled = flags.get('active-only') !== true
    const response = await client.call('outboundWebhooks.list', { includeDisabled })
    printResult(response, json, ({ webhooks }) =>
      webhooks.length > 0
        ? webhooks.map(formatWebhookRow).join('\n')
        : 'No outbound webhooks registered.'
    )
  },
  'outbound-webhook update': async ({ client, flags, json }) => {
    const id = getRequiredStringFlag(flags, 'id').trim()
    if (!id) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --id')
    }
    const enable = flags.get('enable') === true
    const disable = flags.get('disable') === true
    if (enable && disable) {
      throw new RuntimeClientError('invalid_argument', 'Pass only one of --enable or --disable')
    }
    const clearName = flags.get('clear-name') === true
    const name = getPresentNonBlankStringFlag(flags, 'name')
    if (clearName && name !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass either --name or --clear-name, not both'
      )
    }
    const clearFilters = flags.get('clear-filters') === true
    const { provided: hasFilters, filters } = parsePresentFilters(flags)
    if (clearFilters && hasFilters) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass either --clear-filters or filter flags (--execution-host/--workspace/--session/--dispatch/--agent), not both'
      )
    }
    const rotateSecret = flags.get('rotate-secret') === true
    const secret = await resolveOptionalSecret(flags)
    if (rotateSecret && secret !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass either --rotate-secret or --secret/--secret-stdin, not both'
      )
    }
    const eventsRaw = getPresentNonBlankStringFlag(flags, 'events')
    const params = {
      id,
      ...(clearName ? { name: null } : name !== undefined ? { name } : {}),
      ...(eventsRaw !== undefined ? { events: parseEventsCsv(eventsRaw) } : {}),
      ...(clearFilters ? { filters: {} } : hasFilters ? { filters } : {}),
      ...(enable ? { enabled: true } : disable ? { enabled: false } : {}),
      ...(secret !== undefined ? { secret } : {}),
      ...(rotateSecret ? { rotateSecret: true } : {})
    }
    if (Object.keys(params).length <= 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Provide at least one field to update (--name, --clear-name, --events, --execution-host/--workspace/--session/--dispatch/--agent, --clear-filters, --enable, --disable, --secret, --secret-stdin, or --rotate-secret)'
      )
    }
    const response = await client.call('outboundWebhooks.update', params)
    printResult(response, json, ({ webhook, generatedSecret }) => {
      const lines = [formatWebhookRow(webhook)]
      if (generatedSecret) {
        lines.push(`New signing secret (shown once; store securely): ${generatedSecret}`)
      }
      return lines.join('\n')
    })
  },
  'outbound-webhook delete': async ({ client, flags, json }) => {
    const id = getRequiredStringFlag(flags, 'id').trim()
    if (!id) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --id')
    }
    const response = await client.call('outboundWebhooks.delete', { id })
    printResult(response, json, ({ deleted }) =>
      deleted
        ? `Deleted outbound webhook ${escapeTerminalControlCharacters(id, true)}.`
        : `Outbound webhook ${escapeTerminalControlCharacters(id, true)} was not found.`
    )
  },
  'outbound-webhook test': async ({ client, flags, json }) => {
    const id = getRequiredStringFlag(flags, 'id').trim()
    if (!id) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --id')
    }
    const response = await client.call('outboundWebhooks.test', { id })
    printResult(response, json, ({ delivered, status, error, eventId }) =>
      delivered
        ? `Delivered test event ${eventId} (HTTP ${status ?? 'ok'}).`
        : `Test event ${eventId} failed (${error ?? 'unknown_error'}${status ? `, HTTP ${status}` : ''}).`
    )
    if (!response.result.delivered) {
      process.exitCode = 1
    }
  }
}
