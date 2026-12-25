import { afterEach, describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/items/bot-item.test-fixture'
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

it('includes links on history lines and instructs not to re-suggest started items', () => {
  const prompt = lookAroundPrompt({
    focus: '',
    history: {
      open: [
        { title: 'Review PR 42', link: 'https://github.com/acme-test/widget/pull/42' },
        { title: 'Fix local lint' }
      ],
      started: [{ title: 'Investigate ENG-12', link: 'https://linear.app/acme/issue/ENG-12' }],
      dismissed: [
        { title: 'Close stale ticket', link: 'https://github.com/acme-test/widget/issues/9' }
      ]
    }
  })

  expect(prompt).toContain(
    [
      'Still listed (suggest again with the same title and link only if still true):',
      '- Review PR 42 (https://github.com/acme-test/widget/pull/42)',
      '- Fix local lint'
    ].join('\n')
  )
  expect(prompt).toContain(
    [
      'They already started these recently: never suggest them again, in any wording:',
      '- Investigate ENG-12 (https://linear.app/acme/issue/ENG-12)'
    ].join('\n')
  )
  expect(prompt).toContain(
    [
      'They dismissed these: never suggest them again, in any wording:',
      '- Close stale ticket (https://github.com/acme-test/widget/issues/9)'
    ].join('\n')
  )
})
