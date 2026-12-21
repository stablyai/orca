// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  botConnectorRowKey,
  followBotConnectorPage,
  openBotConnectorPage,
  useBotConnectorPage
} from './bot-connector-page'
import type { BotRef } from '@/lib/bot-hosts'

afterEach(() => {
  cleanup()
  openBotConnectorPage(null)
})

it('a rename that finishes after another page opened leaves that page open', () => {
  const bot: BotRef = { hostId: 'local', id: 'bot-1' }
  const entries = [{ key: 'app:old' }, { key: 'app:new' }, { key: 'slack:T1' }]
  const { result } = renderHook(() => useBotConnectorPage(bot, entries, []))
  const page = (key: string): string => botConnectorRowKey(bot, key)

  act(() => openBotConnectorPage(page('app:old')))
  act(() => followBotConnectorPage(page('app:old'), page('app:new')))
  expect(result.current).toBe(page('app:new'))

  act(() => openBotConnectorPage(page('slack:T1')))
  act(() => followBotConnectorPage(page('app:new'), page('app:renamed')))
  expect(result.current).toBe(page('slack:T1'))
})
