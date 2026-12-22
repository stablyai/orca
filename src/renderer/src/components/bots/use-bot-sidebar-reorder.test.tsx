// @vitest-environment happy-dom
import { fireEvent, render, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { ProjectGroupTabOrderUpdate } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { orderedByPreview } from './bot-sidebar-order-preview'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'

type Commit = (updates: readonly ProjectGroupTabOrderUpdate[]) => void
const drag: { commit: Commit | null } = vi.hoisted(() => ({ commit: null }))
vi.mock('@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag', () => ({
  useFloatingProjectGroupHeaderDrag: (options: {
    onCommitProjectGroupTabOrder: (updates: readonly ProjectGroupTabOrderUpdate[]) => void
  }) => {
    drag.commit = options.onCommitProjectGroupTabOrder
    return {
      state: { draggingGroupId: null, dropIndicatorY: null },
      onHandlePointerDown: () => ({}),
      sessionRef: { current: null }
    }
  }
}))
vi.mock('@/lib/bot-catalog', () => ({ updateBot: () => Promise.resolve() }))
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBotHostState: () => 'live' }))
vi.mock('./bot-manual-sort-switch', () => ({
  captureBotSortSwitchGuard: () => ({ shouldSwitch: () => true, release: () => {} }),
  switchBotSortToManualAfterDrop: () => {}
}))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  isSharedBotHost: () => false,
  setSharedBotSidebarOrder: () => Promise.resolve()
}))
vi.mock('sonner', () => ({ toast: { error: () => {} } }))

function bot(id: string, sidebarOrder: number, pinnedAt?: number): BotSidebarSelectionEntry {
  return {
    kind: 'bot',
    id,
    bot: makeTestBot({ id, hostId: 'local', sidebarOrder, pinnedAt }),
    home: makeFolderWorkspace({ id: `home-${id}` })
  }
}

async function previewOf(
  entries: BotSidebarSelectionEntry[],
  dragged: string,
  newOrder: string[]
): Promise<readonly string[]> {
  const shown: (readonly string[])[] = []
  const { result } = renderHook(() =>
    useBotSidebarReorder(entries, { current: null }, true, true, (ids) => shown.push(ids))
  )
  const { container } = render(
    <button onPointerDown={(event) => result.current.onHandlePointerDown(event, dragged)} />
  )
  fireEvent.pointerDown(container.querySelector('button')!)
  const slotOf = (id: string): unknown => {
    const entry = entries.find((candidate) => candidate.id === id)
    return entry?.kind === 'bot' ? entry.bot.sidebarOrder : undefined
  }
  // A row whose slot already holds its new place is left out, as the real drop leaves it out.
  drag.commit?.(
    newOrder
      .map((groupId, tabOrder) => ({ groupId, tabOrder }))
      .filter(({ groupId, tabOrder }) => slotOf(groupId) !== tabOrder)
  )
  await vi.waitFor(() => expect(shown.length).toBe(1))
  return shown[0]!
}

it('previews a dragged unpinned row below the pinned rows', async () => {
  const entries = [bot('P', 0, 1), bot('Q', 1, 2), bot('a', 0), bot('b', 1), bot('c', 2)]
  expect(await previewOf(entries, 'c', ['c', 'a', 'b'])).toEqual(['P', 'Q', 'c', 'a', 'b'])
})

it('previews a row whose slot already holds its new place where it will sit', async () => {
  // d goes between a and c; a (0) and c (2) already hold their places, so they send no update.
  const entries = [bot('b', 1, 1), bot('a', 0), bot('c', 2), bot('d', 3)]
  expect(await previewOf(entries, 'd', ['a', 'd', 'c'])).toEqual(['b', 'a', 'd', 'c'])
})

it('keeps pinned rows first when a preview ranks an unpinned row ahead of one', () => {
  const entries = [bot('P', 0, 1), bot('Q', 1, 2), bot('a', 0), bot('c', 1)]
  expect(orderedByPreview(entries, ['P', 'c', 'Q', 'a']).map((e) => e.id)).toEqual([
    'P',
    'Q',
    'c',
    'a'
  ])
})
