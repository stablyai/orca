import { expect, it } from 'vitest'
import {
  addFallbackAgent,
  addableFallbackAgents,
  moveFallbackAgent,
  removeFallbackAgent
} from './fallback-agent-list-edit'
import { botFallbackModeUpdate } from '../bots/bot-fallback-mode-edit'

it('reorders, adds and removes without repeats or passing five', () => {
  const list = ['codex', 'gemini', 'grok'] as const
  expect(moveFallbackAgent(list, 2, -1)).toEqual(['codex', 'grok', 'gemini'])
  expect(moveFallbackAgent(list, 0, 1)).toEqual(['gemini', 'codex', 'grok'])
  expect(moveFallbackAgent(list, 0, -1)).toEqual(list)
  expect(moveFallbackAgent(list, 2, 1)).toEqual(list)
  expect(addFallbackAgent(list, 'codex')).toEqual(list)
  expect(removeFallbackAgent(list, 'gemini')).toEqual(['codex', 'grok'])
  const full = addFallbackAgent(addFallbackAgent(list, 'kimi'), 'kiro')
  expect(addFallbackAgent(full, 'goose')).toEqual(full)
  expect(addableFallbackAgents(full)).toEqual([])
  expect(addableFallbackAgents(list)).not.toContain('codex')
})

it('starts an own list from what the bot follows now, and saves shared and off without one', () => {
  const shared = ['claude', 'gemini']
  expect(botFallbackModeUpdate({ agent: 'claude' }, 'own', shared)).toEqual({
    fallbackMode: 'own',
    fallbackAgents: ['gemini']
  })
  const own = {
    agent: 'claude' as const,
    fallbackMode: 'off' as const,
    fallbackAgents: ['kimi' as const]
  }
  expect(botFallbackModeUpdate(own, 'own', shared)?.fallbackAgents).toEqual(['kimi'])
  expect(botFallbackModeUpdate(own, 'shared', shared)).toEqual({ fallbackMode: 'shared' })
  expect(botFallbackModeUpdate(own, 'off', shared)).toEqual({ fallbackMode: 'off' })
})

it('refuses to seed an own list while the shared list has not loaded', () => {
  expect(botFallbackModeUpdate({ agent: 'claude' }, 'own', null)).toBeNull()
  expect(botFallbackModeUpdate({ agent: 'claude' }, 'shared', null)).toEqual({
    fallbackMode: 'shared'
  })
  expect(botFallbackModeUpdate({ agent: 'claude' }, 'off', null)).toEqual({ fallbackMode: 'off' })
  const saved = { agent: 'claude' as const, fallbackAgents: ['kimi' as const] }
  expect(botFallbackModeUpdate(saved, 'own', null)).toEqual({
    fallbackMode: 'own',
    fallbackAgents: ['kimi']
  })
})
