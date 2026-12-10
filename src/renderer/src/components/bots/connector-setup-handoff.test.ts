import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { registerSettingsLeaveGuard } from '../settings/page/settings-leave-guard'
import { PAIRED_HOST } from './bot-host-twins.test-fixture'
import { handOffConnectorSetup, takeConnectorSetup } from './connector-setup-handoff'

// Only the bot page's navigation is faked: a remote bot's home needs a paired host behind it.
const openBotHome = vi.hoisted(() => vi.fn<(bot: Bot) => boolean>())
vi.mock('@/lib/bot-catalog', () => ({ openBotHome, readBots: () => [] }))

// A bot on a paired host: only those hand their setup to the bot's page.
const REMOTE_BOT = stampBotHost(PAIRED_HOST, makeTestBot({ id: 'bot-remote' }))

/** Settings with an unsaved draft: its discard question waits until the test answers it. */
function settingsWithUnsavedDraft(): { answer: (discard: boolean) => Promise<void> } {
  let resolve: (discard: boolean) => void = () => {}
  const unregister = registerSettingsLeaveGuard(
    () =>
      new Promise<boolean>((r) => {
        resolve = r
      })
  )
  cleanups.push(unregister)
  useAppStore.setState({ settingsWindowOpen: true })
  return {
    answer: async (discard) => {
      resolve(discard)
      // Let leaveSettingsThen's continuation run.
      await Promise.resolve()
      await Promise.resolve()
    }
  }
}

const cleanups: (() => void)[] = []

beforeEach(() => {
  openBotHome.mockReset()
  openBotHome.mockReturnValue(true)
})

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  takeConnectorSetup(REMOTE_BOT)
  useAppStore.setState({ settingsWindowOpen: false })
})

describe('handOffConnectorSetup', () => {
  it('starts a setup from the workspace here, even with Settings floating over it', () => {
    useAppStore.setState({ settingsWindowOpen: true })
    const startHere = vi.fn()

    expect(handOffConnectorSetup(REMOTE_BOT, 'linear', false, startHere)).toBe(false)
    expect(openBotHome).not.toHaveBeenCalled()
    expect(useAppStore.getState().settingsWindowOpen).toBe(true)
  })

  it('moves nothing before the discard question is answered, and nothing on Cancel', async () => {
    const settings = settingsWithUnsavedDraft()
    const startHere = vi.fn()

    expect(handOffConnectorSetup(REMOTE_BOT, 'linear', true, startHere)).toBe(true)
    expect(openBotHome).not.toHaveBeenCalled()

    await settings.answer(false)
    expect(openBotHome).not.toHaveBeenCalled()
    expect(useAppStore.getState().settingsWindowOpen).toBe(true)
    expect(takeConnectorSetup(REMOTE_BOT)).toBeNull()
    expect(startHere).not.toHaveBeenCalled()
  })

  it('on Discard leaves Settings, opens the bot page and hands it the setup', async () => {
    const settings = settingsWithUnsavedDraft()
    const startHere = vi.fn()

    handOffConnectorSetup(REMOTE_BOT, 'linear', true, startHere)
    await settings.answer(true)

    expect(openBotHome).toHaveBeenCalledWith(REMOTE_BOT)
    expect(useAppStore.getState().settingsWindowOpen).toBe(false)
    expect(takeConnectorSetup(REMOTE_BOT)).toBe('linear')
    expect(startHere).not.toHaveBeenCalled()
  })

  it('stays in Settings and starts the setup there when the bot page cannot open', async () => {
    openBotHome.mockReturnValue(false)
    const settings = settingsWithUnsavedDraft()
    const startHere = vi.fn()

    handOffConnectorSetup(REMOTE_BOT, 'slack', true, startHere)
    await settings.answer(true)

    expect(useAppStore.getState().settingsWindowOpen).toBe(true)
    expect(takeConnectorSetup(REMOTE_BOT)).toBeNull()
    expect(startHere).toHaveBeenCalledOnce()
  })
})
