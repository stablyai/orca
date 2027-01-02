import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { FRAME, StartPage } from '../start-page-fixture-form'
import {
  changeSentPrompts,
  type SentPrompt
} from '../../native-chat/prompt-history/prompt-history-storage'

const PROFILE = 'fixture-prompt-history'
const PROMPTS: readonly (readonly [string, string | undefined, number])[] = [
  [
    'Fix the cart badge. It keeps the old count after an item is removed, until the page reloads.',
    'shop',
    2
  ],
  ['Why does checkout time out for carts over 200 items?', 'shop', 38],
  [
    'Move the payment retries into a queue.\n\nKeep the current limits and add a test for the case where the provider answers twice.',
    'api',
    190
  ],
  ['Draft the release notes for 2.4', undefined, 60 * 26],
  ['What is left before we ship?', 'Release crew', 60 * 24 * 3],
  ['Update the onboarding copy', 'docs', 60 * 24 * 6],
  ['Look into the flaky search test', 'customer-platform-frontend-worker', 60 * 24 * 9]
]

const seed = (): void => {
  FRAME.setup()
  void changeSentPrompts(PROFILE, () =>
    PROMPTS.map(([text, sentTo, minutesAgo], index): SentPrompt => ({
      id: `prompt-${index}`,
      draft: {
        text,
        images: index === 1 ? [{ id: 'shot', path: '/tmp/cart.png' }] : [],
        savedAt: Date.now() - minutesAgo * 60_000
      },
      stagedPaths: [],
      ...(sentTo ? { sentTo } : {})
    }))
  )
}
const HISTORY = {
  ...FRAME,
  store: { ...FRAME.store, activeOrcaProfileId: PROFILE },
  setup: seed
}
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const button = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[data-start-page-prompt-history]')
  if (!found || getComputedStyle(found).visibility === 'hidden') {
    throw new Error('The prompt history button is missing')
  }
  return found
}
const openList = async (): Promise<void> => {
  await wait(300)
  button().click()
  await wait(300)
}
const rightClick = (target: Element | null): void => {
  const { left = 0, top = 0 } = target?.getBoundingClientRect() ?? {}
  target?.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: left + 40, clientY: top + 12 })
  )
}
const tall = (page: React.JSX.Element) => (): React.JSX.Element => (
  <div className="min-h-[560px]">{page}</div>
)

export const atRest = defineFixture({
  ...HISTORY,
  render: () => <StartPage />,
  interact: () => wait(300)
})
export const hiddenForChat = defineFixture({
  ...HISTORY,
  store: {
    ...HISTORY.store,
    settings: { ...getDefaultSettings(''), agentDefaultSurface: 'chat' }
  },
  render: () => <StartPage />,
  interact: async () => {
    await wait(300)
    document
      .querySelector('[data-native-chat-prompt-editor]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      )
    await wait(300)
    const icon = document.querySelector('[data-start-page-prompt-history]')
    if (!icon || getComputedStyle(icon).visibility !== 'hidden') {
      throw new Error('Chat is the default, so the history button must stay hidden')
    }
    if (document.querySelector('[cmdk-input]')) {
      throw new Error('The up arrow opened the history')
    }
  }
})
export const atRestNarrow = defineFixture({
  ...HISTORY,
  width: 332,
  render: () => <StartPage />,
  interact: () => wait(300)
})
export const listOpen = defineFixture({
  ...HISTORY,
  render: tall(<StartPage />),
  interact: openList
})
export const listOpenNarrow = defineFixture({
  ...HISTORY,
  width: 332,
  render: tall(<StartPage />),
  interact: openList
})
export const buttonMenu = defineFixture({
  ...HISTORY,
  render: tall(<StartPage />),
  interact: async () => {
    await wait(300)
    rightClick(button())
    await wait(300)
  }
})
export const rowMenu = defineFixture({
  ...HISTORY,
  render: tall(<StartPage />),
  interact: async () => {
    await openList()
    rightClick(document.querySelectorAll('[cmdk-item]')[1] ?? null)
    await wait(300)
  }
})
export const noMatches = defineFixture({
  ...HISTORY,
  render: tall(<StartPage />),
  interact: async () => {
    await openList()
    const input = document.querySelector<HTMLInputElement>('[cmdk-input]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'zebra')
    input?.dispatchEvent(new Event('input', { bubbles: true }))
    await wait(200)
  }
})
export const reused = defineFixture({
  ...HISTORY,
  render: () => <StartPage />,
  interact: async () => {
    await wait(300)
    document
      .querySelector('[data-native-chat-prompt-editor]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      )
    await wait(300)
    document
      .querySelector('[cmdk-input]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      )
    await wait(400)
    if (!document.activeElement?.closest('[data-native-chat-prompt-editor]')) {
      throw new Error('The task box did not get the keyboard back')
    }
  }
})
