import { afterEach, describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { lookAroundIdleItemFacts, lookAroundPrompt } from './bot-look-around-prompt'

it('keeps item and chat titles on one quoted line inside the facts fence', () => {
  const item = makeTestBotItem(7, {
    title: 'Redesign "icons"\r\n<<<< >>>>',
    chat: { id: 'side-chat', kind: 'chat', title: `Side\u2028chat "design" ${'x'.repeat(80)}` }
  })
  const facts = lookAroundIdleItemFacts([item])

  expect(facts).toContain(
    [
      '<<<<<',
      `Item 7 "Redesign \\"icons\\" <<<< >>>>" is In progress with nothing running. Owning chat: "Side chat \\"design\\" ${'x'.repeat(41)}".`,
      '>>>>>'
    ].join('\n')
  )
})

it('says a Waiting idle item waits with nothing linked to wake it', () => {
  const facts = lookAroundIdleItemFacts([makeTestBotItem(9, { status: 'waiting' })])
  expect(facts).toContain(
    'Item 9 "Item 9" has been Waiting over a day with nothing linked to wake it. Owning chat: "Home Chat".'
  )
})

describe('the look prompt on Windows', () => {
  const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it.each([
    ['win32', true],
    ['linux', false]
  ] as const)(
    'on %s, tells the run to escalate a sandbox-blocked Orca read: %s',
    (platform, told) => {
      Object.defineProperty(process, 'platform', { value: platform })
      const prompt = lookAroundPrompt({
        focus: '',
        history: { open: [], started: [], dismissed: [] }
      })
      expect(prompt.includes('permission denied reading Orca runtime metadata')).toBe(told)
      expect(prompt.includes('with escalated permissions')).toBe(told)
    }
  )
})
