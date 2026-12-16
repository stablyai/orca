// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  BotSettingsLeaveGuardContext,
  createBotSettingsLeaveGuards
} from '@/components/bots/settings-view/bot-settings-leave-guard'
import { BotMemoryList } from './BotMemoryList'

afterEach(cleanup)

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
