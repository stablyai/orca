// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { openBotItemInHome } from '@/components/bots/items/bot-item-open'
import { NativeChatMentionNamesContext } from '../native-chat-markdown-mentions'
import { NativeChatBotItemNoteRow } from './NativeChatBotItemNoteRow'
import { NativeChatBotItemStatusRow } from './NativeChatBotItemStatusRow'

vi.mock('@/components/bots/items/bot-item-open', () => ({ openBotItemInHome: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const ROOM = ['Maya']

it("draws the owner's item comment as chat draws their message: mention chips and Markdown", () => {
  const { container } = render(
    <TooltipProvider>
      <NativeChatMentionNamesContext.Provider value={ROOM}>
        <NativeChatBotItemNoteRow
          note={{
            noteId: 'n1',
            by: 'owner',
            entries: [
              {
                uid: 'item-1',
                number: 1,
                title: 'Share links',
                status: 'working',
                event: 'commented',
                text: 'ask [Bot: Layout owner](bot:b-1) and @Maya about **the default**'
              }
            ]
          }}
        />
      </NativeChatMentionNamesContext.Provider>
    </TooltipProvider>
  )
  const chips = [...container.querySelectorAll('[data-orca-mention]')].map(
    (chip) => chip.textContent
  )
  expect(chips).toEqual(['@Layout owner', '@Maya'])
  expect(container.querySelector('strong')?.textContent).toBe('the default')
  expect(container.textContent).not.toContain('](bot:')
  expect(container.textContent).not.toContain('**')
})

it("renders the agent's own status move as a quiet full-row clickable status line with hover-only arrow", () => {
  const { container } = render(
    <TooltipProvider>
      <NativeChatBotItemStatusRow
        note={{
          noteId: 'w-1',
          by: 'bot',
          entries: [
            {
              uid: 'item-41',
              number: 41,
              title: 'Fix login redirect',
              status: 'working',
              event: 'status',
              from: 'planned',
              to: 'working'
            }
          ]
        }}
      />
    </TooltipProvider>
  )
  const row = container.querySelector<HTMLButtonElement>('[data-bot-item-status-row]')
  expect(row?.tagName).toBe('BUTTON')
  expect(row?.textContent).toContain('Fix login redirect')
  expect(row?.textContent).toContain('In progress')
  expect(
    row?.querySelector('[data-timeline-right-slot="open"]')?.getAttribute('data-reveal-on-hover')
  ).toBe('true')
  fireEvent.click(row!)
  expect(openBotItemInHome).toHaveBeenCalledWith('item-41', undefined)
})
