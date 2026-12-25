// @vitest-environment happy-dom
// A new run moves the newest row behind it: the keyboard focus stays on that row, or goes to its line.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { botChatListView } from '../../../../shared/bots/bot-chat-tree-view'
import { BotChatRows } from './BotChatRows'

// "x…" is any other chat between the runs.
const run = (chatId: string): BotChatTreeChat => ({
  chatId,
  title: chatId,
  origin: 'automation',
  foldableRunOf: chatId.startsWith('x') ? undefined : 'a',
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
        pinned={[]}
        searching={false}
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

it('moves the focus to the row in its place when the focused row leaves the list', () => {
  const { show } = list(['x1', 'x2', 'x3'])
  screen.getByText('x2').focus()
  show(['x1', 'x3'])
  expect(document.activeElement).toBe(screen.getByText('x3'))
  show(['x1'])
  expect(document.activeElement).toBe(screen.getByText('x1'))
})

it('keeps the focus on a row that moves down, and on its row when the focused control goes', () => {
  const view = (pinned: string[], rest: string[], menu: boolean) => (
    <BotChatRows
      pinned={pinned.map((id) => ({ chat: run(id), matches: null }))}
      hits={rest.map((id) => ({ chat: run(id), matches: null }))}
      searching={false}
      renderChat={({ chatId }) => (
        <>
          <button>{chatId}</button>
          {menu ? <button>{`${chatId} menu`}</button> : null}
        </>
      )}
    />
  )
  const { rerender } = render(view(['x2'], ['x1', 'x3'], true))
  const menu = screen.getByText('x2 menu')
  menu.focus()
  rerender(view([], ['x1', 'x2', 'x3'], true))
  expect(document.activeElement).toBe(menu)
  rerender(view([], ['x1', 'x2', 'x3'], false))
  expect(document.activeElement).toBe(screen.getByText('x2'))
})

it('never takes the focus back once it has left the line', () => {
  const { show } = list(['a3', 'a2', 'a1'])
  screen.getByText('a3').focus()
  show(['a4', 'a3', 'a2', 'a1'])
  line().blur()
  show(['a4', 'a3', 'a2', 'a1'])
  expect(document.activeElement).toBe(document.body)
})

it('keeps the focus on its own line when a run of either group is deleted', () => {
  const { show } = list(['6', '5', '4', 'x', '3', '2', '1', '0'])
  const [upper, lower] = screen.getAllByRole('button', { name: /more runs/ })
  lower!.focus()
  show(['6', '5', 'x', '3', '2', '1'])
  expect(document.activeElement).toBe(lower)
  expect(upper!.isConnected).toBe(false)
})

it('stays open or closed as runs join one after the other and a search comes and goes', () => {
  const { show, rendered } = list(['a3', 'a2', 'a1'])
  fireEvent.click(line())
  for (const newest of [4, 5, 6, 7]) {
    show([newest, newest - 1, newest - 2].map((nth) => `a${nth}`))
  }
  expect(rendered()).toEqual(['a7', 'a6', 'a5'])
  show(['a7'])
  show(['a8', 'a7', 'a6'])
  expect(rendered()).toEqual(['a8', 'a7', 'a6'])
  fireEvent.click(line())
  show(['a9', 'a8', 'a7'])
  expect(rendered()).toEqual(['a9'])
})

it('builds no rows for a closed group', () => {
  const { rendered } = list(['a3', 'a2', 'a1'])
  expect(rendered()).toEqual(['a3'])
  fireEvent.click(line())
  expect(rendered()).toEqual(['a3', 'a3', 'a2', 'a1'])
})
