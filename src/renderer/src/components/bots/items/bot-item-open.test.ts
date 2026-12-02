// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { BotRef } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { openBotItem, useBotItemOpenRequest } from './bot-item-open'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('opens only the current item when its consumer mounts after an Activity abort', () => {
  const bot: BotRef = { id: 'fixture', hostId: LOCAL_EXECUTION_HOST_ID }
  const activity = new AbortController()
  openBotItem(bot, 'aborted-item', activity.signal)
  activity.abort()
  const opened: string[] = []
  const recordOpen = (uid: string): void => {
    opened.push(uid)
  }
  const consumer = renderHook(() => useBotItemOpenRequest(bot, recordOpen))
  expect(opened).toEqual([])
  consumer.unmount()

  const previous = new AbortController()
  openBotItem(bot, 'replaced-item', previous.signal)
  openBotItem(bot, 'current-item')
  previous.abort()
  renderHook(() => useBotItemOpenRequest(bot, recordOpen))
  expect(opened).toEqual(['current-item'])
})
