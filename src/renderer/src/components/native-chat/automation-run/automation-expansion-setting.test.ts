import { beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useAppStore } from '@/store'
import { setAutomationExpansion } from './automation-expansion-setting'

// Every choice rewrites one saved list, so a save that starts from a stale list loses another choice.
let saved: GlobalSettings
let held: (() => void)[]

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

async function answerAll(): Promise<void> {
  await settle()
  while (held.length > 0) {
    held.shift()!()
    await settle()
  }
}

beforeEach(() => {
  saved = getDefaultSettings('/home/test')
  held = []
  useAppStore.setState({ settings: structuredClone(saved) })
  const set = (updates: Partial<GlobalSettings>): Promise<GlobalSettings> =>
    new Promise((resolve) => {
      held.push(() => {
        saved = { ...saved, ...updates }
        resolve(structuredClone(saved))
      })
    })
  vi.stubGlobal('window', { api: { settings: { set } } })
})

it('keeps every choice made before the first save answers, the last click winning', async () => {
  setAutomationExpansion('news', true)
  setAutomationExpansion('audit', true)
  setAutomationExpansion('news', false)
  await answerAll()
  expect(saved.nativeChatExpandedAutomationResults).toEqual(['audit'])
})

it('keeps a choice whose save another settings write overtakes', async () => {
  setAutomationExpansion('news', true)
  await settle()
  void useAppStore.getState().updateSettings({ compactWorktreeCards: true })
  // Starts once the first save answers, before the overtaking write publishes anything.
  setAutomationExpansion('audit', true)
  await answerAll()
  expect(saved.nativeChatExpandedAutomationResults).toEqual(['news', 'audit'])
})
