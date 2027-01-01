// @vitest-environment happy-dom
// A delete can take minutes. Its end may close the bot's page, never the page someone opened meanwhile.
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { readBotSettingsPlace, setBotSettingsPlace } from '@/lib/bots/settings/bot-settings-place'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import type { SettingsRenderContext } from '../page/settings-render-context'
import { renderBotsSettingsSections } from './settings-bots-section-renderer'

const scout = makeTestBot({ id: 'scout' })
const other = makeTestBot({ id: 'other' })
const catalog = vi.hoisted((): { bots: unknown[]; deleted: () => void } => ({
  bots: [],
  deleted: () => {}
}))
vi.mock('@/lib/bot-catalog', async (original) => ({
  ...(await original<object>()),
  useBots: () => catalog.bots,
  readBots: () => catalog.bots
}))
vi.mock('../../bots/settings-view/BotSettingsRoot', () => ({
  BotSettingsRoot: ({ bot, onDeleted }: { bot: { id: string }; onDeleted: () => void }) => {
    if (bot.id === 'scout') {
      catalog.deleted = onDeleted
    }
    return null
  }
}))

const openSettingsTarget = vi.fn()

function Settings({ open }: { open: string }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a bot's section reads only these fields.
  const context = {
    navigation: {
      navSections: ['bot-scout', 'bot-other'].map((id) => ({ id, title: id, description: '' })),
      getSectionSearchEntries: () => []
    },
    view: { isSectionMounted: () => true }
  } as unknown as SettingsRenderContext
  return createElement(
    ActiveSettingsSectionProvider,
    { value: open },
    createElement(TooltipProvider, null, renderBotsSettingsSections(context))
  )
}

beforeEach(() => {
  catalog.bots = [scout, other]
  setBotSettingsPlace('page', null)
  useAppStore.setState({ openSettingsTarget })
  openSettingsTarget.mockClear()
})
afterEach(cleanup)

/** The delete ends while Settings shows `open`: the bot is off the list, then its page hears of it. */
function finishDelete(view: ReturnType<typeof render>, open: string): void {
  catalog.bots = [other]
  view.rerender(createElement(Settings, { open }))
  act(() => catalog.deleted())
}

it('leaves the page of the deleted bot for the list', () => {
  const view = render(createElement(Settings, { open: 'bot-scout' }))
  finishDelete(view, 'bot-scout')
  expect(openSettingsTarget).toHaveBeenCalledExactlyOnceWith({ pane: 'bots', repoId: null })
  expect(readBotSettingsPlace('page')).toBeNull()
})

it("keeps another bot's page opened while the delete ran", () => {
  const view = render(createElement(Settings, { open: 'bot-scout' }))
  view.rerender(createElement(Settings, { open: 'bot-other' }))
  finishDelete(view, 'bot-other')
  expect(openSettingsTarget).not.toHaveBeenCalled()
})
