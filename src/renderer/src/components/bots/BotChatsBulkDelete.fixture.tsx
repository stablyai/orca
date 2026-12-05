import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from '../../component-fixtures/fixture-bot-panel'

const states = {
  width: 350,
  store: { ...botPanelPage(true, null), rightSidebarTab: 'bot-chats' as const },
  setup: stubBotPanel(
    {
      workers: [],
      inProgress: [],
      completed: [],
      automations: [],
      waits: [],
      upNext: { state: { running: false, seenAt: 1 }, items: [] }
    },
    fixtureCos,
    [
      fixtureChat('home', 'Home Chat', { origin: 'home', tab: true }),
      fixtureChat('active', 'Active side chat', { live: 'replying' }),
      fixtureChat('finished-side', 'Finished review', { closed: true }),
      fixtureChat('finished-run', 'Finished automation run', { origin: 'automation', closed: true })
    ]
  ),
  render: () => <BotPanelFrame />
}

const button = (frame: HTMLElement, name: string): HTMLButtonElement | undefined =>
  [...frame.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === name)

export const list = defineFixture(states)

export const confirmation = defineFixture({
  ...states,
  interact: async (frame) => {
    // The fixture uses the asynchronous bot host read, like the real panel.
    await new Promise((resolve) => setTimeout(resolve, 300))
    button(frame, 'Select closed chats')?.click()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    frame.querySelector<HTMLButtonElement>('[aria-label="Select Finished review"]')?.click()
    frame.querySelector<HTMLButtonElement>('[aria-label="Select Finished automation run"]')?.click()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    button(frame, 'Delete selected')?.click()
  }
})
