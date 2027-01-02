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
vi.mock('@/lib/clipboard/copy-link-text', () => ({ copyLinkText: async () => false }))

afterEach(cleanup)

async function renderPreview(onClose: () => void = () => {}): Promise<void> {
  await act(async () => {
    render(
      createElement(BotSharePreview, {
        bot: { ...makeTestBot({ id: 'b1', name: 'Tide helper' }), hostId: 'local' },
        onClose,
        linkState: {
          read: { kind: 'read', link: null },
          setLink: () => {},
          reread: () => {},
          otherLinks: false
        }
      })
    )
  })
}

/** Radix starts listening for outside presses one task after the dialog mounts. */
async function settleOutsideListener(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

/** A modal dialog settles an outside press on the click that follows it. */
async function pressOutside(): Promise<void> {
  fireEvent.pointerDown(document.body)
  fireEvent.click(document.body)
}

it('sends once and locks every choice until the publish ends', async () => {
  let fail = (_error: Error): void => {}
  publish.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
  await renderPreview()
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

it('closes on an outside press while the share has no edits', async () => {
  const onClose = vi.fn()
  await renderPreview(onClose)
  await settleOutsideListener()
  await pressOutside()
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('keeps a typed setup note when an outside press would close the dialog', async () => {
  const onClose = vi.fn()
  await renderPreview(onClose)
  fireEvent.click(screen.getByRole('button', { name: /Setup note/ }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Setup note' }), {
    target: { value: 'Use the staging key' }
  })
  await settleOutsideListener()
  await pressOutside()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Setup note' })).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('keeps a changed tick on an outside press until it is switched back', async () => {
  const onClose = vi.fn()
  await renderPreview(onClose)
  await settleOutsideListener()
  await act(async () => screen.getByRole('switch').click())
  await pressOutside()
  expect(onClose).not.toHaveBeenCalled()
  await act(async () => screen.getByRole('switch').click())
  await pressOutside()
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('closes on an outside press once the share is published', async () => {
  publish.mockResolvedValue({
    share: { id: 's1', url: 'https://app.onorca.dev/bots/share/x', pinnedVersionId: 'v1' },
    version: { versionId: 'v1', packageDigest: 'd1' }
  })
  const onClose = vi.fn()
  await renderPreview(onClose)
  fireEvent.click(screen.getByRole('button', { name: /Setup note/ }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Setup note' }), {
    target: { value: 'Use the staging key' }
  })
  await act(async () => {
    screen.getByRole('button', { name: 'Publish link' }).click()
  })
  await settleOutsideListener()
  await pressOutside()
  expect(onClose).toHaveBeenCalledTimes(1)
})
