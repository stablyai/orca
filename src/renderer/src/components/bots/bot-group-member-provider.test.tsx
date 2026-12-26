// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroupMessage } from '../../../../shared/bots/groups/bot-group'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { useBotGroupReaders } from './groups/use-bot-group-readers'

it('prefers member.agent over bot.agent and mis-stamped turns, and falls back to turn.agent on older hosts', () => {
  const bot: Bot = makeTestBot({ id: 'bot-a', name: 'Scout', agent: 'codex', hostId: 'local' })
  const sessionId = 'bot-group-member-a'
  const misStampedTurn: BotGroupMessage = {
    id: 'm-1',
    groupId: 'g-1',
    sequence: 1,
    author: { kind: 'owner' },
    text: 'hi',
    createdAt: 1,
    turns: [
      {
        operationId: 'op-1',
        botId: bot.id,
        botName: bot.name,
        avatar: null,
        agent: 'codex',
        sessionId
      }
    ]
  }
  const antigravityTurn: BotGroupMessage = {
    ...misStampedTurn,
    turns: [{ ...misStampedTurn.turns[0]!, agent: 'antigravity' }]
  }

  const withMemberAgentEmpty = renderHook(() =>
    useBotGroupReaders(
      { hostId: 'local', members: [{ botId: bot.id, sessionId, agent: 'antigravity' }] },
      [bot],
      []
    )
  )
  expect(withMemberAgentEmpty.result.current[0]?.agent).toBe('antigravity')

  const withMemberAgentAndMisStampedTurn = renderHook(() =>
    useBotGroupReaders(
      { hostId: 'local', members: [{ botId: bot.id, sessionId, agent: 'antigravity' }] },
      [bot],
      [misStampedTurn]
    )
  )
  expect(withMemberAgentAndMisStampedTurn.result.current[0]?.agent).toBe('antigravity')

  const legacyHostWithoutMemberAgent = renderHook(() =>
    useBotGroupReaders(
      { hostId: 'local', members: [{ botId: bot.id, sessionId }] },
      [bot],
      [antigravityTurn]
    )
  )
  expect(legacyHostWithoutMemberAgent.result.current[0]?.agent).toBe('antigravity')
})
