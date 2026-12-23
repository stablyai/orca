// @vitest-environment happy-dom
// A new run moves the newest row behind it: the keyboard focus stays on that row, or goes to its line.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { botChatListView } from '../../../../shared/bots/bot-chat-tree-view'
import { BotChatRows } from './BotChatRows'

const run = (chatId: string): BotChatTreeChat => ({
  chatId,
  title: chatId,
  origin: 'automation',
  foldableRunOf: 'a',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0
})

afterEach(cleanup)

function list(ids: string[]) {
  let rendered: string[] = []
  const view = (chatIds: string[]) => {
    rendered = []
    return (
      <BotChatRows
        hits={botChatListView(chatIds.map(run), { steps: 0, query: '', search: null }).found}
        renderChat={(chat) => {
          rendered.push(chat.chatId)
          return <button>{chat.chatId}</button>
        }}
      />
    )
  }
  const { rerender } = render(view(ids))
  return { show: (next: string[]) => rerender(view(next)), rendered: () => rendered }
}

const line = () => screen.getByRole('button', { name: /more runs/ })

it('keeps the focus on a row that moves into an open group', () => {
  const { show } = list(['a3', 'a2', 'a1'])
  fireEvent.click(line())
  const row = screen.getByText('a3')
  row.focus()
  show(['a4', 'a3', 'a2', 'a1'])
  expect(screen.getByText('a3')).toBe(row)
  expect(document.activeElement).toBe(row)
})

it('moves the focus to the line when the focused row folds away', () => {
  const { show } = list(['a3', 'a2', 'a1'])
  screen.getByText('a3').focus()
  show(['a4', 'a3', 'a2', 'a1'])
  expect(document.activeElement).toBe(line())
})

it('builds no rows for a closed group', () => {
  const { rendered } = list(['a3', 'a2', 'a1'])
  expect(rendered()).toEqual(['a3'])
  fireEvent.click(line())
  expect(rendered()).toEqual(['a3', 'a3', 'a2', 'a1'])
})
