// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { BotSharePreview } from './BotShareFlow'

const publish = vi.hoisted(() => vi.fn())
vi.mock('./bot-share-rpc', async (original) => ({
  ...(await original<object>()),
  prepareBotShare: async () => ({
    candidate: {
      candidateId: 'c1',
      bot: { purpose: '', tools: [], schedules: [], eventSuggestions: [] },
      leftOut: [],
      notIncluded: [],
      flags: [],
      automationIds: { schedules: [], eventSuggestions: [] },
      available: {
        soulLines: 1,
        skills: [],
        tools: [],
        schedules: [],
        eventSuggestions: [],
        memory: [{ topic: 'tides', lines: 1 }]
      }
    }
  }),
  publishBotShare: publish
}))

afterEach(cleanup)

it('sends once and locks every choice until the publish ends', async () => {
  let fail = (_error: Error): void => {}
  publish.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
  await act(async () => {
    render(
      createElement(BotSharePreview, {
        bot: { ...makeTestBot({ id: 'b1', name: 'Tide helper' }), hostId: 'local' },
        onClose: () => {},
        linkState: {
          read: { kind: 'read', link: null },
          setLink: () => {},
          reread: () => {},
          otherLinks: false
        }
      })
    )
  })
  const memory = screen.getByRole('switch')
  const button = screen.getByRole('button', { name: 'Publish link' })
  await act(async () => {
    button.click()
    button.click()
  })
  expect(publish).toHaveBeenCalledTimes(1)
  expect(memory.closest('[inert]')).not.toBeNull()

  await act(async () => fail(new Error('offline')))
  expect(memory.closest('[inert]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Publish link' }))
  expect(publish).toHaveBeenCalledTimes(2)
})
