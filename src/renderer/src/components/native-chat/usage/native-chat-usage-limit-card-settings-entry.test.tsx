// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatUsageLimitCard } from './NativeChatUsageLimitCard'
import { UsageLimitFixtureProviders } from './native-chat-usage-limit-fixture-state'

afterEach(cleanup)

const settingsOpener = vi.hoisted(() => vi.fn())
vi.mock('./native-chat-usage-limit-auto-continue-setting', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, openUsageLimitContinueSetting: settingsOpener }
})

function renderCard(): void {
  render(
    <TooltipProvider>
      <UsageLimitFixtureProviders
        state={{ agent: 'Codex', window: 'session', resetIn: 134, auto: 'scheduled' }}
        active
      >
        {(block) => (
          <NativeChatUsageLimitCard
            block={block}
            failure={block.failure as never}
            onSummary={() => {}}
          />
        )}
      </UsageLimitFixtureProviders>
    </TooltipProvider>
  )
}

const settingsItem = (): HTMLElement | null =>
  screen.queryByRole('menuitem', { name: /Auto-continue settings/ })

it('keeps the Settings entry in More after the clock cancels the cut', async () => {
  renderCard()

  // The clock is the card's only control here; pressing it cancels the schedule.
  fireEvent.click(screen.getByRole('button', { name: /Don't continue/ }))
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }), {
    button: 0,
    bubbles: true
  })
  await screen.findByRole('menu')

  // The other clock action is now resume, so More must keep Settings reachable.
  expect(settingsItem()).not.toBeNull()
  fireEvent.click(settingsItem()!)
  expect(settingsOpener).toHaveBeenCalledTimes(1)
})
