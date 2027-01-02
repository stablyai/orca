import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ChatUiHereCornerCard } from './ChatUiHereCornerCard'

function cornerCard({
  swapped = false,
  uiLanguage = 'en'
}: { swapped?: boolean; uiLanguage?: 'en' | 'ru' } = {}) {
  return defineFixture({
    width: 360,
    store: {
      settings: createGlobalSettingsFixture({
        agentDefaultSurface: 'terminal',
        uiLanguage,
        ...(swapped && {
          telemetry: {
            optedIn: true,
            installId: 'install',
            existedBeforeTelemetryRelease: true,
            chatUiLaunchTipCohort: 'treatment',
            chatUiLaunchTipButtonEmphasis: 'swapped'
          }
        })
      })
    },
    render: () => <ChatUiHereCornerCard onAnsweringChange={() => {}} onClose={() => {}} />,
    interact: async (frame) => {
      await i18n.changeLanguage(await loadRendererUiLanguage(uiLanguage))
      await new Promise(requestAnimationFrame)
      const card = frame.querySelector('[role="complementary"]')?.getBoundingClientRect()
      const buttons = [...frame.querySelectorAll('[role="complementary"] [data-slot="button"]')]
      if (!card || buttons.length !== 2) {
        throw new Error('Corner card actions did not render')
      }
      for (const button of buttons) {
        const { left, right } = button.getBoundingClientRect()
        if (left < card.left || right > card.right) {
          throw new Error(
            `"${button.textContent}" overflows the card (${left}-${right} vs ${card.left}-${card.right})`
          )
        }
      }
    }
  })
}

export const open = cornerCard()
export const swappedButtons = cornerCard({ swapped: true })
export const russian = cornerCard({ uiLanguage: 'ru' })
export const russianSwappedButtons = cornerCard({ swapped: true, uiLanguage: 'ru' })
