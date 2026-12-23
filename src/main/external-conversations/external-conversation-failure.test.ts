import { expect, it } from 'vitest'
import { drainReplyText } from '../connector-cloud/connector-reply-outcome-sentence'
import { ConnectorFailure } from '../../shared/connectors/connector-failure-contract'
import { replyEventsOf } from '../connector-cloud/connector-reply-outbox'
import { connectorFailure } from './external-conversation-failure'

const reason = 'API Error: 503 All accounts are temporarily unavailable'

it('preserves a public provider error through a failed Slack reply without turning it into an answer', () => {
  const failure = connectorFailure(
    { kind: 'providerResponseFailed', detail: { audience: 'person', text: reason } },
    'claude'
  )
  const [event] = replyEventsOf([
    {
      account: 'ada',
      deliveryId: 'd1',
      conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' },
      sessionId: 'chat-1',
      epoch: 'e',
      messageId: 'm1',
      queued: false,
      fill: {
        outcome: 'failed',
        answerDeliveryId: 'd1',
        failure: ConnectorFailure.parse(failure),
        filledAt: 1
      }
    }
  ])
  expect(event?.failure).toMatchObject({ category: 'agent_error', providerError: reason })
  expect(event?.outcome).toBe('failed')
  expect(event?.prose).toBeUndefined()
})

it('keeps private details out of failure events even when a peer supplies a forged reason', () => {
  expect(
    connectorFailure(
      { kind: 'providerResponseFailed', detail: { audience: 'log', text: reason } },
      'claude'
    ).providerError
  ).toBeUndefined()
  for (const text of [
    'Bearer secret',
    '10.0.0.1',
    'corp.internal',
    '/Users/private',
    'C:\\private',
    '<!channel>',
    '<@U123>',
    '\nstack trace',
    'unexpected output'
  ]) {
    const providerError = `${reason} ${text}`
    const failure = connectorFailure(
      { kind: 'providerResponseFailed', detail: { audience: 'person', text: providerError } },
      'claude'
    )
    expect(failure.providerError).toBeUndefined()
    expect(ConnectorFailure.parse({ ...failure, providerError }).providerError).toBeUndefined()
  }
})

it('does not interpolate Slack syntax or private machine names in the legacy failure notice', () => {
  const row = {
    sessionId: 'chat-1',
    conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' },
    fill: {
      outcome: 'failed',
      answerDeliveryId: 'd1',
      filledAt: 1,
      failure: connectorFailure(
        { kind: 'providerResponseFailed', detail: { audience: 'person', text: reason } },
        'claude'
      )
    }
  } as const
  const render = (name?: string) =>
    drainReplyText(row, { hostName: () => 'private.internal', replyBotName: () => name })
  expect(render('Ada')).toBe(
    'Ada stopped. API Error: 503 All accounts are temporarily unavailable\nSend again to retry.'
  )
  for (const name of [
    undefined,
    '<!channel>',
    'Ada\n<@U123>',
    '@here',
    'private.internal',
    '/opt/private'
  ]) {
    expect(render(name)).toBe(
      'The bot stopped. API Error: 503 All accounts are temporarily unavailable\nSend again to retry.'
    )
  }
})
