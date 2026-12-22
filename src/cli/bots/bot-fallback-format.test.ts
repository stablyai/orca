import { expect, it } from 'vitest'
import { botLastFallbackSides } from '../../shared/bots/bot-last-fallback-sides'
import { formatBotShow } from './bot-fallback-format'

const last = {
  from: 'claude',
  to: 'claude',
  at: Date.UTC(2026, 11, 22),
  sessionId: 'chat-1',
  fromModel: 'opus',
  fromEffort: 'high',
  toModel: 'sonnet'
} as const

it('names the model and effort each side of the last fallback ran, as show and the card print it', () => {
  const show = formatBotShow(
    { id: 'bot-1', name: 'Fixture', agent: 'claude', fallbackMode: 'off', lastFallback: last },
    null
  )
  expect(show).toContain(
    'last fallback: claude (opus, high) to claude (sonnet) at 2026-12-22T00:00:00.000Z (chat chat-1); claude (sonnet) is the agent that ran.'
  )
  const label = (agent: string) => (agent === 'claude' ? 'Claude Code' : agent)
  expect(botLastFallbackSides(last, label)).toEqual({
    from: 'Claude Code (opus, high)',
    to: 'Claude Code (sonnet)'
  })
  expect(botLastFallbackSides({ ...last, to: 'codex', toModel: undefined }, label).to).toBe('codex')
})
