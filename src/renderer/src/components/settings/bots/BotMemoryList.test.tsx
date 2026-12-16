// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { beginBotSuggestionsRequest } from '@/components/bots/items/bot-item-open'
import {
  askPanelBeforeSwitchingBots,
  BotSettingsLeaveGuardContext,
  createBotSettingsLeaveGuards,
  usePanelLeaveGuards
} from '@/components/bots/settings-view/bot-settings-leave-guard'
import { setBotSettingsPlace } from '@/components/bots/settings-view/bot-settings-place'
import { BotMemoryList } from './BotMemoryList'

afterEach(() => {
  cleanup()
  setBotSettingsPlace('panel', null)
})

function renderFacts(refresh = async (): Promise<void> => {}) {
  const guards = createBotSettingsLeaveGuards()
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const disk = ['Amber', 'Blue']
  const { unmount } = render(
    <BotSettingsLeaveGuardContext.Provider value={guards}>
      <BotMemoryList
        file={{ disk: '- Amber\n- Blue', refresh }}
        edits={{
          add: async (text) => {
            disk.push(text)
          },
          reword: async () => {},
          forget: async (fact) => {
            await (fact === 'Amber' ? first : second).promise
            disk.splice(disk.indexOf(fact), 1)
          }
        }}
      />
    </BotSettingsLeaveGuardContext.Provider>
  )
  const forget = screen.getAllByRole('button', { name: 'Forget' })
  return { guards, first, second, forget, disk, unmount }
}

it('saves an unrelated draft on close while the last Forget is pending', async () => {
  const { first, second, forget, disk, unmount } = renderFacts()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this' } })
  fireEvent.click(forget[0])
  fireEvent.click(forget[1])
  await act(async () => first.resolve())
  unmount()
  await act(async () => second.resolve())
  expect(disk).toEqual(['Keep this'])
})

it('does not write an accepted draft twice when closing before the refresh returns', async () => {
  const refresh = Promise.withResolvers<void>()
  const { disk, unmount } = renderFacts(() => refresh.promise)
  const quick = screen.getByRole('textbox')
  fireEvent.change(quick, { target: { value: 'Only once' } })
  fireEvent.keyDown(quick, { key: 'Enter' })
  await act(async () => {})
  unmount()
  await act(async () => refresh.resolve())
  expect(disk).toEqual(['Amber', 'Blue', 'Only once'])
})

it('keeps a pending write across an equivalent Memory reopen after the list unmounts', async () => {
  const place = { botId: 'bot', hostId: 'local', page: 'memory' } as const
  setBotSettingsPlace('panel', place)
  const { guards, first, forget, unmount } = renderFacts()
  fireEvent.click(forget[0])
  unmount()
  setBotSettingsPlace('panel', { ...place })
  expect(await guards.ask('suggestions')).toBe(false)
  await act(async () => first.resolve())
  expect(await guards.ask('suggestions')).toBe(true)
})

it('protects the remaining write after an overlapping write fails', async () => {
  const { guards, first, second, forget } = renderFacts()
  fireEvent.click(forget[0])
  fireEvent.click(forget[1])
  await act(async () => first.reject(new Error('Write failed')))
  expect(await guards.ask('suggestions')).toBe(false)
  await act(async () => second.resolve())
  expect(await guards.ask('suggestions')).toBe(true)
})

it('revokes an approved bot switch even if the new write finishes before activation', async () => {
  const { guards, first, forget } = renderFacts()
  renderHook(() => usePanelLeaveGuards(guards))
  const opening = beginBotSuggestionsRequest({ id: 'other', hostId: 'local' }, () => {})
  try {
    expect(await askPanelBeforeSwitchingBots(() => opening.finish(false))).toBe(true)
    fireEvent.click(forget[0])
    await act(async () => first.resolve())
    expect(opening.current()).toBe(false)
    expect(await guards.ask('suggestions')).toBe(true)
  } finally {
    opening.finish(false)
  }
})

it('keeps a second memory draft protected across a successful fact write', async () => {
  const guards = createBotSettingsLeaveGuards()
  const write = Promise.withResolvers<void>()
  const disk = ['Original fact']
  render(
    <BotSettingsLeaveGuardContext.Provider value={guards}>
      <BotMemoryList
        file={{ disk: '- Original fact', refresh: async () => {} }}
        edits={{
          reword: async (_, text) => {
            await write.promise
            disk[0] = text
          },
          add: async (text) => {
            disk.push(text)
          },
          forget: async () => {}
        }}
      />
    </BotSettingsLeaveGuardContext.Provider>
  )
  const quick = screen.getByRole('textbox')
  fireEvent.change(quick, { target: { value: 'Unsubmitted fact' } })
  fireEvent.click(screen.getByText('Original fact'))
  const editor = screen.getByRole('textbox', { name: 'Memory' })
  fireEvent.change(editor, { target: { value: 'Revised fact' } })
  fireEvent.keyDown(editor, { key: 'Enter' })
  expect(await guards.ask('suggestions')).toBe(false)
  await act(async () => write.resolve())
  expect(disk).toEqual(['Revised fact'])
  expect(await guards.ask('suggestions')).toBe(false)
  fireEvent.keyDown(quick, { key: 'Escape' })
  expect(await guards.ask('suggestions')).toBe(true)
})
