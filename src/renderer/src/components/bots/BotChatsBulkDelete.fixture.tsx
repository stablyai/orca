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
      fixtureChat('finished-side', 'Finished review', {
        closed: true,
        closedDeleteSessionIds: ['finished-side']
      }),
      fixtureChat('finished-run', 'Finished automation run', {
        origin: 'automation',
        closed: true,
        closedDeleteSessionIds: ['finished-run']
      }),
      fixtureChat('discord', 'Closed Discord thread', { origin: 'side', closed: true })
    ]
  ),
  render: () => <BotPanelFrame />
}

const button = (frame: HTMLElement, name: string): HTMLButtonElement | undefined =>
  [...frame.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === name)

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 100; tries++) {
    const found = find()
    if (found) {
      return found
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Closed chat fixture did not reach the expected state')
}

export const list = defineFixture(states)

export const selection = defineFixture({
  ...states,
  interact: async (frame) => {
    const select = await waitFor(() => button(frame, 'Select closed chats'))
    select.click()
    await waitFor(() => frame.querySelector('[aria-label="Select Finished review"]'))
  }
})

export const confirmation = defineFixture({
  ...states,
  interact: async (frame) => {
    const select = await waitFor(() => button(frame, 'Select closed chats'))
    select.click()
    const review = await waitFor(() =>
      frame.querySelector<HTMLButtonElement>('[aria-label="Select Finished review"]')
    )
    const run = await waitFor(() =>
      frame.querySelector<HTMLButtonElement>('[aria-label="Select Finished automation run"]')
    )
    review.click()
    run.click()
    const remove = await waitFor(() => button(frame, 'Delete selected'))
    remove.click()
    await waitFor(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[role="alertdialog"], [role="dialog"]')
      ).find(
        (dialog) =>
          dialog.getClientRects().length > 0 &&
          getComputedStyle(dialog).visibility === 'visible' &&
          ['Delete selected chats?', 'Finished review', 'Finished automation run'].every((entry) =>
            dialog.textContent?.includes(entry)
          )
      )
    )
  }
})
