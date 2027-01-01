// A delete can take minutes. Its end closes the deleted bot's pages, never a page opened meanwhile.
import { createContext, createElement, Fragment, useContext, useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { useMarkWorkspaceInFront } from '../navigation/workspace-in-front'
import { useLeaveDeletedBot } from './use-leave-deleted-bot'

const replace = vi.hoisted(() => vi.fn())
const Focused = createContext(false)
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => () => void) => {
    const focused = useContext(Focused)
    useEffect(() => (focused ? effect() : undefined), [focused, effect])
  }
}))
vi.mock('../navigation/route-handoff', () => ({ useRouteHandoff: () => ({ replace }) }))

type Screen = { at: string; worktreeId?: string; hostId?: string }
const SESSION: Screen = { at: 'session' }
let leave = (): void => {}
let renderer: ReactTestRenderer | null = null

function Page({ at, worktreeId = 'folder:scout', hostId = 'mac' }: Screen) {
  useMarkWorkspaceInFront({ hostId, worktreeId, executionHost: undefined })
  const leaveDeleted = useLeaveDeletedBot(hostId, worktreeId, 'page')
  if (at === 'session') {
    leave = leaveDeleted
  }
  return null
}

/** The screens of the stack, the last one in front. */
function show(...stack: Screen[]): void {
  const pages = stack.map((screen, index) =>
    createElement(
      Focused,
      { key: screen.at, value: index === stack.length - 1 },
      createElement(Page, screen)
    )
  )
  const tree = createElement(Fragment, null, ...pages)
  act(() => {
    if (renderer) {
      renderer.update(tree)
    } else {
      renderer = create(tree)
    }
  })
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  replace.mockClear()
})

it.each<[string, Screen[]]>([
  ['its Items page, back from Settings', [SESSION, { at: 'items' }]],
  ['its chat, back from Items', [SESSION]],
  ['another of its chats, over Items', [SESSION, { at: 'items' }, { at: 'chat' }]]
])('closes a page of the deleted bot: %s', (_page, stack) => {
  show(SESSION, { at: 'items' })
  const deleted = leave
  show(...stack)
  deleted()
  expect(replace).toHaveBeenCalledExactlyOnceWith('/h/mac')
})

it.each<[string, Screen[]]>([
  ['another bot over it', [SESSION, { at: 'chat', worktreeId: 'folder:moss' }]],
  ['another bot in its place', [{ at: 'session', worktreeId: 'folder:moss' }]],
  ['the same id on another computer', [{ at: 'chat', hostId: 'studio' }]],
  ['the list', []]
])('stays where the person went: %s', (_page, stack) => {
  show(SESSION, { at: 'items' })
  const deleted = leave
  show(...stack)
  deleted()
  expect(replace).not.toHaveBeenCalled()
})
