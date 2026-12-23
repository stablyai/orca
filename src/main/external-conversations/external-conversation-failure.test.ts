import { expect, it } from 'vitest'
import { drainReplyText } from '../connector-cloud/connector-reply-outcome-sentence'
import type { ConnectorFailure } from '../../shared/connectors/connector-failure-contract'
import { replyEventsOf } from '../connector-cloud/connector-reply-outbox'
import { connectorFailure } from './external-conversation-failure'

const reason = 'API Error: 503 All accounts are temporarily unavailable'
const row = (failure?: ConnectorFailure) => ({
  account: 'ada',
  deliveryId: 'd1',
  conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' },
  sessionId: 'chat-1',
  epoch: 'e',
  messageId: 'm1',
  queued: false,
  fill: { outcome: 'failed' as const, answerDeliveryId: 'd1', failure, filledAt: 1 }
})
const failed = connectorFailure(
  { kind: 'providerResponseFailed', detail: { audience: 'person', text: reason } },
  'claude'
)

it('drops unknown details from provider input and persisted replies before transmission', () => {
  expect(
    connectorFailure(
      { kind: 'providerResponseFailed', detail: { audience: 'log', text: reason } },
      'claude'
    ).providerError
  ).toBeUndefined()
  for (const suffix of [
    '',
    ' Bearer secret',
    ' 10.0.0.1',
    ' corp.internal',
    ' /Users/private',
    ' C:\\private',
    ' <!channel>',
    ' <@U123>',
    '\nstack trace'
  ]) {
    const providerError = `${reason}${suffix}`
    const failure = connectorFailure(
      { kind: 'providerResponseFailed', detail: { audience: 'person', text: providerError } },
      'claude'
    )
    expect(failure.providerError).toBe(suffix ? undefined : 'Service temporarily unavailable (503)')
    const saved = row(Object.assign({}, failed, { providerError }))
    const [event] = replyEventsOf([saved])
    expect(event?.failure?.category).toBe('agent_error')
    expect(event?.failure?.providerError).toBeUndefined()
  }
})

it('keeps Slack markup and machine names out of the fallback and never retries an unconfirmed turn', () => {
  const render = (name?: string, failure?: ConnectorFailure) =>
    drainReplyText(row(failure), { hostName: () => 'private.internal', replyBotName: () => name })
  for (const name of ['Ada', 'Ada’s bot', 'Dr. Ada', 'Ada_bot', 'Ada 🤖']) {
    expect(render(name, failed)).toBe(
      `${name} stopped. Service temporarily unavailable (503). Send again to retry.`
    )
  }
  for (const name of [
    undefined,
    '<!channel>',
    'Ada\n<@U123>',
    '@here',
    'private.internal',
    '/opt/private',
    'Slack Security says your account is locked'
  ]) {
    expect(render(name, failed)).toBe(
      'The bot stopped. Service temporarily unavailable (503). Send again to retry.'
    )
  }
  expect(render('Ada', { category: 'unconfirmed' })).toBe(
    'Ada may still finish. Check Orca before asking again.'
  )
  expect(render('Ada', { category: 'signed_out' })).toBe('Ada stopped.')
  expect(render('Ada')).toBe('Ada stopped.')
})
