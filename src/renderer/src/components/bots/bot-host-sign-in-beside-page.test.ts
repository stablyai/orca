import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  openSettingsWithUnsavedDraft,
  type UnsavedSettings
} from '../settings/page/settings-unsaved-draft.test-fixture'
import { PAIRED_HOST } from './bot-host-twins.test-fixture'
import { showSignInBesidePage } from './bot-host-sign-in-beside-page'

// Only the bot page's navigation is faked: a remote bot's home needs a paired host behind it.
const openBotHome = vi.hoisted(() => vi.fn<(bot: Bot) => boolean>())
vi.mock('@/lib/bot-catalog', () => ({ openBotHome, readBots: () => [], readHostBots: () => [] }))

const REMOTE_BOT = stampBotHost(PAIRED_HOST, makeTestBot({ id: 'bot-remote' }))

let settings: UnsavedSettings | null = null

beforeEach(() => {
  openBotHome.mockReset()
  openBotHome.mockReturnValue(true)
})

afterEach(() => {
  settings?.close()
  settings = null
  useAppStore.setState({ settingsWindowOpen: false })
})

describe('showSignInBesidePage', () => {
  it('starts the sign-in right away without Settings open', () => {
    const startSignIn = vi.fn()

    showSignInBesidePage(PAIRED_HOST, REMOTE_BOT, startSignIn)

    expect(openBotHome).toHaveBeenCalledWith(REMOTE_BOT)
    expect(startSignIn).toHaveBeenCalledOnce()
  })

  it('from Settings starts no sign-in before the discard answer, nor on Cancel', async () => {
    settings = openSettingsWithUnsavedDraft()
    const startSignIn = vi.fn()

    showSignInBesidePage(PAIRED_HOST, REMOTE_BOT, startSignIn)
    expect(startSignIn).not.toHaveBeenCalled()

    await settings.answer(false)
    expect(startSignIn).not.toHaveBeenCalled()
    expect(openBotHome).not.toHaveBeenCalled()
    expect(useAppStore.getState().settingsWindowOpen).toBe(true)
  })

  it('from Settings starts the sign-in beside the bot page on Discard', async () => {
    settings = openSettingsWithUnsavedDraft()
    const startSignIn = vi.fn()

    showSignInBesidePage(PAIRED_HOST, REMOTE_BOT, startSignIn)
    await settings.answer(true)

    expect(openBotHome).toHaveBeenCalledWith(REMOTE_BOT)
    expect(useAppStore.getState().settingsWindowOpen).toBe(false)
    expect(startSignIn).toHaveBeenCalledOnce()
  })
})
