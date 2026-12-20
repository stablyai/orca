// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { beginBotSuggestionsRequest } from '@/components/bots/items/bot-item-open'
import {
  askPanelBeforeOpeningSuggestions,
  BotSettingsLeaveGuardContext,
  createBotSettingsLeaveGuards,
  usePanelLeaveGuards
} from '@/components/bots/settings-view/bot-settings-leave-guard'
import { setBotSettingsPlace } from '@/components/bots/settings-view/bot-settings-place'
import {
  addBotMemoryFact,
  dropBotMemoryFact,
  editBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../../shared/bot-memory-lines'
import { BotMemoryHistory } from './BotMemoryHistory'
import { BotMemoryList } from './BotMemoryList'

afterEach(() => {
  cleanup()
  setBotSettingsPlace('panel', null)
})

function renderFacts(refresh = async (): Promise<void> => {}, initial = '- Amber\n- Blue') {
  const guards = createBotSettingsLeaveGuards()
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  let memory = initial
  const disk = () => parseBotMemoryFacts(memory).map((fact) => fact.text)
  let pending = Promise.resolve()
  function Facts() {
    const [contents, setContents] = useState(initial)
    return (
      <BotMemoryList
        file={{
          disk: contents,
          refresh: async () => {
            await refresh()
            setContents(memory)
          }
        }}
        edits={{
          add: async (text) => {
            await pending
            // Keep duplicate writes observable even when the host would deduplicate them.
            memory = addBotMemoryFact('', text, '2025-01-01') + memory
          },
          reword: async (fact, text) => {
            await pending
            const source = parseBotMemoryFacts(memory).find((entry) => entry.text === fact)
            if (source) {
              memory = editBotMemoryFact(memory, source, text)
            }
          },
          forget: async (fact) => {
            pending = (fact === 'Amber' ? first : second).promise
            await pending
            const { text, dropped } = dropBotMemoryFact(memory, fact)
            memory = text
            return dropped > 0
          }
        }}
      />
    )
  }
  const { unmount } = render(
    <BotSettingsLeaveGuardContext.Provider value={guards}>
      <Facts />
    </BotSettingsLeaveGuardContext.Provider>
  )
  const forget = screen.getAllByRole('button', { name: 'Forget' })
  const replaceOnDisk = (text: string) => {
    memory = text
  }
  return { guards, first, second, forget, disk, replaceOnDisk, unmount }
}

it('does not restore a forgotten fact from a Quick Add draft on close', async () => {
  const { first, forget, disk, unmount } = renderFacts()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '  - Amber  ' } })
  fireEvent.click(forget[0])
  unmount()
  await act(async () => first.resolve())
  expect(disk()).toEqual(['Blue'])
})

it('keeps the source fact when closing during Forget of a matching reword draft', async () => {
  const { second, disk, unmount } = renderFacts()
  fireEvent.click(screen.getByText('Amber'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Memory' }), { target: { value: 'Blue' } })
  fireEvent.click(screen.getByRole('button', { name: 'Forget' }))
  unmount()
  await act(async () => second.resolve())
  expect(disk()).toEqual(['Amber'])
})

it('saves a distinct draft when a concurrent date change turns a reword into an addition', async () => {
  const { second, disk, replaceOnDisk, unmount } = renderFacts()
  fireEvent.click(screen.getByText('Amber'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Memory' }), {
    target: { value: '2025-02-03 Blue' }
  })
  replaceOnDisk('- 2024-04-01 Amber\n- Blue')
  fireEvent.click(screen.getByRole('button', { name: 'Forget' }))
  await act(async () => second.resolve())
  await act(async () => unmount())
  expect(disk()).toEqual(['2025-02-03 Blue', 'Amber'])
})

it.each([
  ['- Amber', '- 2024-04-01 Amber\n- Amber', '2025-02-03 Blue'],
  ['Amber', '- Amber', '- Blue']
])(
  'keeps %s and the distinct draft when the source changes back without a refresh',
  async (original, changed, draft) => {
    const { second, disk, replaceOnDisk, unmount } = renderFacts(undefined, `${original}\n- Blue`)
    fireEvent.click(screen.getByText('Amber'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Memory' }), { target: { value: draft } })
    replaceOnDisk(`${changed}\n- Blue`)
    fireEvent.click(screen.getByRole('button', { name: 'Forget' }))
    await act(async () => second.resolve())
    replaceOnDisk(original)
    await act(async () => unmount())
    expect(disk()).toEqual([draft, 'Amber'])
  }
)

it('does not restore a forgotten fact when a later refresh reattaches the same draft', async () => {
  const { second, disk, replaceOnDisk, unmount } = renderFacts()
  const quick = screen.getByRole('textbox')
  fireEvent.click(screen.getByText('Amber'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Memory' }), {
    target: { value: '2025-02-03 Blue' }
  })
  replaceOnDisk('- 2024-04-01 Amber\n- Blue')
  fireEvent.click(screen.getByRole('button', { name: 'Forget' }))
  await act(async () => second.resolve())
  replaceOnDisk('- Amber')
  fireEvent.change(quick, { target: { value: 'Green' } })
  await act(async () => {
    fireEvent.keyDown(quick, { key: 'Enter' })
  })
  await act(async () => unmount())
  expect(disk()).toEqual(['Green', 'Amber'])
})

it('keeps a distinct draft when Forget finds no match for a literal prefix', async () => {
  const { second, forget, disk, unmount } = renderFacts(undefined, '- * Blue')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Blue' } })
  fireEvent.click(forget[0])
  await act(async () => second.resolve())
  await act(async () => unmount())
  expect(disk()).toEqual(['Blue', '* Blue'])
})

it('saves an unrelated draft on close while the last Forget is pending', async () => {
  const { first, second, forget, disk, unmount } = renderFacts()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this' } })
  fireEvent.click(forget[0])
  fireEvent.click(forget[1])
  await act(async () => first.resolve())
  unmount()
  await act(async () => second.resolve())
  expect(disk()).toEqual(['Keep this'])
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
  expect(disk()).toEqual(['Only once', 'Amber', 'Blue'])
})

it('keeps both close-time writes protected after Facts unmounts, even if one fails', async () => {
  const guards = createBotSettingsLeaveGuards()
  const add = Promise.withResolvers<void>()
  const reword = Promise.withResolvers<void>()
  const { unmount } = render(
    <BotSettingsLeaveGuardContext.Provider value={guards}>
      <BotMemoryList
        file={{ disk: '- Amber', refresh: async () => {} }}
        edits={{ add: () => add.promise, reword: () => reword.promise, forget: async () => false }}
      />
    </BotSettingsLeaveGuardContext.Provider>
  )
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Blue' } })
  fireEvent.click(screen.getByText('Amber'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Memory' }), { target: { value: 'Red' } })
  unmount()
  expect.soft(await guards.ask('suggestions')).toBe(false)
  await act(async () => reword.reject(new Error('Write failed')))
  expect.soft(await guards.ask('suggestions')).toBe(false)
  await act(async () => add.resolve())
  expect(await guards.ask('suggestions')).toBe(true)
})

it('revokes a previously approved switch even when Undo finds nothing left to change', async () => {
  const guards = createBotSettingsLeaveGuards()
  const undo = Promise.withResolvers<boolean>()
  renderHook(() => usePanelLeaveGuards(guards))
  const { unmount } = render(
    <BotSettingsLeaveGuardContext.Provider value={guards}>
      <BotMemoryHistory
        version="- Amber"
        load={async () => [
          {
            id: 'one',
            at: 1,
            by: { kind: 'owner' },
            chat: null,
            change: { added: [{ line: '- Amber', after: null }], removed: [] },
            undoable: true
          }
        ]}
        undo={() => undo.promise}
        onChanged={async () => {}}
      />
    </BotSettingsLeaveGuardContext.Provider>
  )
  fireEvent.click(await screen.findByRole('button'))
  const opening = beginBotSuggestionsRequest({ id: 'other', hostId: 'local' }, () => {})
  try {
    expect(await askPanelBeforeOpeningSuggestions(() => opening.finish(false))).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    unmount()
    expect.soft(await guards.ask('suggestions')).toBe(false)
    await act(async () => undo.resolve(false))
    expect(await guards.ask('suggestions')).toBe(true)
    expect(opening.current()).toBe(false)
  } finally {
    opening.finish(false)
  }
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
    expect(await askPanelBeforeOpeningSuggestions(() => opening.finish(false))).toBe(true)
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
          forget: async () => false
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
