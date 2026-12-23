// @vitest-environment happy-dom
// The Bots list's group row and search result while another window holds the group's home.
import type { ComponentProps } from 'react'
import { act, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { BotGroupRow } from './BotGroupRow'
import type { BotSidebarRow } from './BotSidebarRow'
import { useBotSidebarSearch } from './use-bot-sidebar-search'

const row = vi.hoisted(() => ({ open: (): void => {} }))
vi.mock('./BotSidebarRow', () => ({
  BotSidebarRow: ({ onOpen }: Pick<ComponentProps<typeof BotSidebarRow>, 'onOpen'>) => {
    row.open = () => onOpen({ detail: 1, target: window })
    return null
  }
}))
vi.mock('@/lib/bot-group-catalog', () => ({ openBotGroup: vi.fn(async () => 'group-1') }))

const home = makeFolderWorkspace({ id: 'room-home' })
const group: BotGroup = {
  id: 'group-1',
  name: 'Release crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: home.id,
  replyMode: { kind: 'mentions' },
  members: [],
  threads: []
}
const savedEntries = [{ kind: 'group' as const, id: group.id }]
const select = vi.fn(async () => ({ ok: true }))

function homeHeldBy(owner: string): void {
  const workspaceKey = folderWorkspaceKey(home.id)
  setWindowOwnershipSnapshot(
    owner === MAIN_WINDOW_KEY
      ? { claims: [], ownerByWorkspace: {} }
      : {
          claims: [
            { windowKey: owner, claims: [{ kind: 'workspace', hostId: 'local', workspaceKey }] }
          ],
          ownerByWorkspace: { [workspaceIdentityOf('local', workspaceKey)]: owner }
        },
    { hydrated: true }
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(window, {
    api: { ownership: { windowKey: MAIN_WINDOW_KEY, windowKind: 'main', select } }
  })
})
afterEach(() => homeHeldBy(MAIN_WINDOW_KEY))

const owners = [
  { holder: 'this window', owner: MAIN_WINDOW_KEY, shownHere: 1 },
  { holder: 'another window', owner: 'home-window', shownHere: 0 }
]

it.each(owners)('the row opens the room with its home in $holder', async ({ owner, shownHere }) => {
  homeHeldBy(owner)
  const onOpen = vi.fn()
  render(
    <BotGroupRow
      group={group}
      home={home}
      members={[]}
      isActive={false}
      onOpen={onOpen}
      onManageMembers={vi.fn()}
      onDelete={vi.fn()}
    />
  )

  await act(async () => row.open())

  expect(openBotGroup).toHaveBeenCalledExactlyOnceWith(group)
  // Another window shows the room, so this one keeps its own view.
  expect(onOpen).toHaveBeenCalledTimes(shownHere)
})

it.each(owners)('search opens the room with its home in $holder', async ({ owner, shownHere }) => {
  homeHeldBy(owner)
  const onOpenBot = vi.fn()
  const { result } = renderHook(() =>
    useBotSidebarSearch({ listRef: { current: null }, savedEntries, onOpenBot })
  )

  await act(async () => result.current.select({ kind: 'group', id: group.id, group, home }))

  expect(openBotGroup).toHaveBeenCalledExactlyOnceWith(group)
  expect(select).not.toHaveBeenCalled()
  expect(onOpenBot).toHaveBeenCalledTimes(shownHere)
})
