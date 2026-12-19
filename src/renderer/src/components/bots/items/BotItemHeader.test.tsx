// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { BotItemHeader } from './BotItemHeader'

const callBotRpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc
}))
vi.mock('../bot-host-capability', () => ({ botHostTakes: () => true }))
vi.mock('../bot-presentation', () => ({ botErrorMessage: (error: unknown) => String(error) }))
vi.mock('sonner', () => ({ toast: { error: () => {} } }))

afterEach(() => {
  cleanup()
  callBotRpc.mockReset()
})

const bot = makeTestBot({ id: 'bot-a' })
const snoozing = { snooze: () => {}, pick: () => {}, dialog: null }

function header(item: BotItem): React.JSX.Element {
  return (
    <TooltipProvider>
      <BotItemHeader
        bot={bot}
        item={item}
        chatTitle="Home Chat"
        deleted={false}
        onStatus={() => {}}
        snoozing={snoozing}
        headerRef={{ current: null }}
      />
    </TooltipProvider>
  )
}

it('sends the version captured when editing began, not a refreshed one', async () => {
  callBotRpc.mockResolvedValue({ uid: 'uid-1', eventId: 'e11', unchanged: false })
  const { rerender } = render(header(makeTestBotItem(1, { title: 'Original', version: 3 })))
  fireEvent.click(screen.getAllByRole('button', { name: 'Rename item' })[0]!)
  fireEvent.change(screen.getByRole('textbox', { name: 'Item title' }), {
    target: { value: 'My draft' }
  })
  rerender(header(makeTestBotItem(1, { title: 'Theirs', version: 4 })))
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Item title' }), { key: 'Enter' })
  await waitFor(() => expect(callBotRpc).toHaveBeenCalledOnce())
  expect(callBotRpc).toHaveBeenCalledWith(bot, 'bots.items.owner.edit', {
    botId: bot.id,
    item: 'uid-1',
    title: 'My draft',
    expectedVersion: 3
  })
})

it('waits for the committed snapshot before restarting the editor', async () => {
  callBotRpc.mockResolvedValue({ uid: 'uid-1', eventId: 'e11', unchanged: false })
  const { rerender } = render(header(makeTestBotItem(1, { title: 'Original', version: 3 })))
  fireEvent.click(screen.getAllByRole('button', { name: 'Rename item' })[0]!)
  fireEvent.change(screen.getByRole('textbox', { name: 'Item title' }), {
    target: { value: 'First' }
  })
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Item title' }), { key: 'Enter' })
  await waitFor(() => expect(callBotRpc).toHaveBeenCalledOnce())
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Item title' })).toBeNull())
  expect(screen.getAllByRole('button', { name: 'Rename item' })[0]!.textContent).toContain('First')
  const renameButtons = screen.getAllByRole('button', { name: 'Rename item' })
  expect(renameButtons.every((button) => (button as HTMLButtonElement).disabled)).toBe(true)
  fireEvent.click(renameButtons[0]!)
  expect(screen.queryByRole('textbox', { name: 'Item title' })).toBeNull()
  rerender(header(makeTestBotItem(1, { title: 'First', version: 4 })))
  await waitFor(() =>
    expect(
      screen
        .getAllByRole('button', { name: 'Rename item' })
        .every((button) => !(button as HTMLButtonElement).disabled)
    ).toBe(true)
  )
  fireEvent.click(screen.getAllByRole('button', { name: 'Rename item' })[0]!)
  const input = screen.getByRole('textbox', { name: 'Item title' }) as HTMLInputElement
  expect(input.value).toBe('First')
  fireEvent.change(input, { target: { value: 'Second' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(callBotRpc).toHaveBeenCalledTimes(2))
  expect(callBotRpc.mock.calls[1]![2]).toMatchObject({ title: 'Second', expectedVersion: 4 })
})

it('keeps the draft on its original version across a conflict retry until the edit restarts', async () => {
  callBotRpc.mockRejectedValueOnce(new Error('item_changed'))
  callBotRpc.mockRejectedValueOnce(new Error('item_changed'))
  callBotRpc.mockResolvedValueOnce({ uid: 'uid-1', eventId: 'e12', unchanged: false })
  const { rerender } = render(header(makeTestBotItem(1, { title: 'Original', version: 3 })))
  fireEvent.click(screen.getAllByRole('button', { name: 'Rename item' })[0]!)
  fireEvent.change(screen.getByRole('textbox', { name: 'Item title' }), {
    target: { value: 'My draft' }
  })
  rerender(header(makeTestBotItem(1, { title: 'Theirs', version: 4 })))
  const input = (): HTMLElement => screen.getByRole('textbox', { name: 'Item title' })
  fireEvent.keyDown(input(), { key: 'Enter' })
  await waitFor(() => expect(callBotRpc).toHaveBeenCalledTimes(1))
  expect(callBotRpc.mock.calls[0]![2]).toMatchObject({ expectedVersion: 3 })
  fireEvent.keyDown(input(), { key: 'Enter' })
  await waitFor(() => expect(callBotRpc).toHaveBeenCalledTimes(2))
  expect(callBotRpc.mock.calls[1]![2]).toMatchObject({ expectedVersion: 3 })
  fireEvent.keyDown(input(), { key: 'Escape' })
  fireEvent.click(screen.getAllByRole('button', { name: 'Rename item' })[0]!)
  fireEvent.change(input(), { target: { value: 'My draft' } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  await waitFor(() => expect(callBotRpc).toHaveBeenCalledTimes(3))
  expect(callBotRpc.mock.calls[2]![2]).toMatchObject({ expectedVersion: 4 })
})
