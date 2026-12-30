import {
  OUTBOUND_AGENT_EVENT_TYPES,
  type OutboundAgentEventType,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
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

function formatWebhookRow(hook: OutboundWebhookView): string {
  const status = hook.pausedReason
    ? `paused(${hook.pausedReason})`
    : hook.enabled
      ? 'enabled'
      : 'disabled'
  const label = hook.name ? ` "${hook.name}"` : ''
  return `${hook.id}${label}  [${status}]  ${hook.urlDisplay}  events=${hook.events.join(',')}`
}

export const OUTBOUND_WEBHOOK_HANDLERS: Record<string, CommandHandler> = {
  'outbound-webhook register': async ({ client, flags, json }) => {
    const url = getRequiredStringFlag(flags, 'url')
    const events = parseEventsCsv(getRequiredStringFlag(flags, 'events'))
    const name = getOptionalStringFlag(flags, 'name')
    const secret = getOptionalStringFlag(flags, 'secret')
    const workspaceId = getOptionalStringFlag(flags, 'workspace')
    const sessionId = getOptionalStringFlag(flags, 'session')
    const dispatchId = getOptionalStringFlag(flags, 'dispatch')
    const agent = getOptionalStringFlag(flags, 'agent')
    const filters = {
      ...(workspaceId ? { workspaceId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(dispatchId ? { dispatchId } : {}),
      ...(agent ? { agent } : {})
    }
    const response = await client.call('outboundWebhooks.register', {
      url,
      events,
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
      ...(name ? { name } : {}),
      ...(secret ? { secret } : {}),
      ...(flags.get('disabled') === true ? { enabled: false } : {})
    })
    printResult(response, json, ({ webhook, generatedSecret }) => {
      const lines = [formatWebhookRow(webhook)]
      if (generatedSecret) {
        lines.push(`Signing secret (shown once): ${generatedSecret}`)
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
    const id = getRequiredStringFlag(flags, 'id')
    const enable = flags.get('enable') === true
    const disable = flags.get('disable') === true
    if (enable && disable) {
      throw new RuntimeClientError('invalid_argument', 'Pass only one of --enable or --disable')
    }
    const eventsRaw = getOptionalStringFlag(flags, 'events')
    const name = getOptionalStringFlag(flags, 'name')
    const response = await client.call('outboundWebhooks.update', {
      id,
      ...(name !== undefined ? { name } : {}),
      ...(eventsRaw ? { events: parseEventsCsv(eventsRaw) } : {}),
      ...(enable ? { enabled: true } : disable ? { enabled: false } : {}),
      ...(flags.get('rotate-secret') === true ? { rotateSecret: true } : {})
    })
    printResult(response, json, ({ webhook, generatedSecret }) => {
      const lines = [formatWebhookRow(webhook)]
      if (generatedSecret) {
        lines.push(`New signing secret (shown once): ${generatedSecret}`)
      }
      return lines.join('\n')
    })
  },
  'outbound-webhook delete': async ({ client, flags, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    const response = await client.call('outboundWebhooks.delete', { id })
    printResult(response, json, ({ deleted }) =>
      deleted ? `Deleted outbound webhook ${id}.` : `Outbound webhook ${id} was not found.`
    )
  },
  'outbound-webhook test': async ({ client, flags, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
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
