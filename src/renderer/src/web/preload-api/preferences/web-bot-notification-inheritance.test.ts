// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { SETTINGS_STORAGE_KEY } from '../web-storage'
import { getStoredSettings } from './web-preferences-store'

afterEach(() => window.localStorage.clear())

it('keeps bots on the agent switches saved before bots had their own', () => {
  const save = (notifications: Record<string, boolean>): void =>
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ notifications }))

  save({ agentTaskComplete: false, agentNeedsInput: true })
  expect(getStoredSettings().notifications).toMatchObject({
    botTaskComplete: false,
    botNeedsInput: true
  })

  save({ agentTaskComplete: false, agentNeedsInput: false, botTaskComplete: true })
  expect(getStoredSettings().notifications).toMatchObject({
    botTaskComplete: true,
    botNeedsInput: false
  })
})
