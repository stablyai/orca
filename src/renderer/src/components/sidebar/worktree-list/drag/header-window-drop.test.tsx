// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useHostHeaderDrag } from './host-header-drag'
import { useProjectGroupHeaderDrag } from './project-group-header-drag'
import {
  dropWorkspacesOutsideWindow,
  projectGroupWindowDrop,
  projectWindowDrop
} from './sidebar-window-drop'

const initial = useAppStore.getState()
const claimed: string[][] = []
const released = new PointerEvent('pointerup', {
  clientX: -300,
  screenX: -300,
  pointerType: 'mouse'
})

// oxlint-disable typescript/consistent-type-assertions -- SAFETY: a header drag reads only these fields.
const group = (id: string, parentGroupId: string | null) =>
  ({ id, name: id, parentGroupId, tabOrder: 0, executionHostId: 'local' }) as ProjectGroup
const repo = (id: string, projectGroupId: string | null, more: Partial<Repo> = {}) =>
  ({ id, path: `/${id}`, displayName: id, projectGroupId, ...more }) as Repo
const worktree = (repoId: string, name: string, more: Partial<Worktree> = {}) =>
  ({ id: `${repoId}::/${name}`, repoId, hostId: 'local', displayName: name, ...more }) as Worktree
const folder = { id: 'notes', name: 'notes', projectGroupId: 'outer' } as FolderWorkspace
const browserTab = { id: 'page' } as AppState['browserTabsByWorktree'][string][number]
const crewHome = { id: 'crew-home', name: 'crew', projectGroupId: 'outer' } as FolderWorkspace
const crew = { id: 'crew', hostId: 'local', folderWorkspaceId: 'crew-home' } as Bot
const nested = [
  worktree('api', 'main', { instanceId: 'parent' }),
  worktree('api', 'child', {
    instanceId: 'child',
    lineage: {
      worktreeId: 'api::/child',
      worktreeInstanceId: 'child',
      parentWorktreeId: 'api::/main',
      parentWorktreeInstanceId: 'parent',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
  } as Partial<Worktree>)
]
// oxlint-enable typescript/consistent-type-assertions

/** Another window owns these; the ones it claims itself are what a move back to main can release. */
function setOwned(workspaceKeys: readonly string[], claimedKeys: readonly string[] = []): void {
  const hostId = LOCAL_EXECUTION_HOST_ID
  const ownerByWorkspace = Object.fromEntries(
    workspaceKeys.map((key) => [workspaceIdentityOf(hostId, key), 'win-2'])
  )
  const claims = claimedKeys.map(
    (workspaceKey) => ({ kind: 'workspace', hostId, workspaceKey }) as const
  )
  setWindowOwnershipSnapshot(
    { claims: claims.length > 0 ? [{ windowKey: 'win-2', claims }] : [], ownerByWorkspace },
    { hydrated: true }
  )
}

/** The same store seen from the window that owns the group. */
function inSecondWindow(dropsOn: string | null): void {
  Object.assign(window.api.ownership!, {
    windowKey: 'win-2',
    windowKind: 'workspace',
    dropTarget: async () => dropsOn
  })
}

beforeEach(() => {
  claimed.length = 0
  vi.stubGlobal('api', {
    ownership: {
      windowKey: MAIN_WINDOW_KEY,
      windowKind: 'main',
      dropTarget: async () => null,
      updateDropHighlight: () => {}
    },
    runtime: {
      call: async ({
        params: { items, item }
      }: {
        params: { items?: { workspaceKey: string }[]; item?: { workspaceKey: string } }
      }) => {
        claimed.push((items ?? [item!]).map(({ workspaceKey }) => workspaceKey))
        return { ok: true, result: { ok: false, code: 'unavailable' } }
      }
    }
  })
  useAppStore.setState({
    projectGroups: [group('outer', null), group('inner', 'outer'), group('empty', null)],
    repos: [
      repo('app', 'outer'),
      repo('api', 'inner'),
      repo('other', null),
      repo('hidden', 'outer', { hiddenAt: 1 })
    ],
    worktreesByRepo: {
      app: [worktree('app', 'main'), worktree('app', 'old', { isArchived: true })],
      api: [worktree('api', 'main')],
      other: [worktree('other', 'main')],
      hidden: [worktree('hidden', 'main')]
    },
    folderWorkspaces: [folder],
    // Nothing runs in these workspaces, so this filter hides them all.
    showSleepingWorkspaces: false
  })
  setOwned([])
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
})

const send = (target: EventTarget, type: string, x: number, y: number) =>
  act(async () => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        buttons: type === 'pointerup' ? 0 : 1,
        pointerId: 6,
        pointerType: 'mouse',
        clientX: x,
        clientY: y,
        screenX: x,
        screenY: y
      })
    )
  })

function Headers({
  of,
  onReorder
}: {
  of: 'groups' | 'hosts'
  onReorder: (order: unknown) => void
}) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const groups = useProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: new Map([['root', ['outer', 'empty']]]),
    projectGroupById: new Map(['outer', 'empty'].map((id) => [id, { parentGroupId: null }])),
    onCommitHeaderOrder: onReorder,
    getScrollContainer: () => listRef.current,
    ...projectGroupWindowDrop
  })
  const hosts = useHostHeaderDrag({
    orderedHostIds: ['local', 'runtime:b'],
    onCommit: onReorder,
    getScrollContainer: () => listRef.current
  })
  return (
    <div ref={listRef} data-testid="list">
      {(of === 'groups' ? ['outer', 'empty'] : (['local', 'runtime:b'] as const)).map(
        (id, index) => (
          <div
            key={id}
            data-testid={id}
            ref={(row) => {
              if (row) {
                row.getBoundingClientRect = () => new DOMRect(0, index * 30, 240, 30)
              }
            }}
            {...(of === 'groups'
              ? {
                  'data-project-group-header-id': id,
                  'data-project-group-header-index': index,
                  'data-project-group-header-bucket': 'root',
                  'data-project-group-header-drag-handle': ''
                }
              : { 'data-host-header-drag-id': id })}
            onPointerDown={(event) =>
              of === 'groups'
                ? groups.onHandlePointerDown(event, id)
                : hosts.onHandlePointerDown(event, id === 'local' ? 'local' : 'runtime:b')
            }
          />
        )
      )}
    </div>
  )
}

async function dragFirstHeader(of: 'groups' | 'hosts', x: number) {
  const onReorder = vi.fn()
  const view = render(<Headers of={of} onReorder={onReorder} />)
  Object.defineProperty(view.getByTestId('list'), 'scrollHeight', { value: 200 })
  await send(view.getByTestId(of === 'groups' ? 'outer' : 'local'), 'pointerdown', 100, 15)
  await send(window, 'pointermove', 100, 58)
  await send(window, 'pointermove', x, 58)
  await send(window, 'pointerup', x, 58)
  return onReorder.mock.calls.length
}

it('shows the dragged header under the pointer from the start until the drag ends', async () => {
  const copies = () =>
    [...document.querySelectorAll<HTMLElement>('[data-worktree-sidebar-drag-preview]')].map(
      ({ style }) => (style.display === 'none' ? 'hidden' : style.transform)
    )
  const view = render(<Headers of="groups" onReorder={() => {}} />)
  await send(view.getByTestId('outer'), 'pointerdown', 100, 15)
  await send(window, 'pointermove', 102, 16)
  expect(copies()).toEqual([])

  for (const [x, y] of [
    [100, 40],
    [2, 58],
    [-300, 58],
    [100, 40]
  ]) {
    await send(window, 'pointermove', x, y)
    expect(copies()).toEqual([`translate3d(${x - 100}px, ${y - 15}px, 0) scale(1.015)`])
  }
  await send(window, 'pointercancel', 100, 40)
  expect(copies()).toEqual([])
})

/** A list scrolled halfway; `scrolledAt` holds the pointer at a point and returns how far the list went. */
function renderScrolledList() {
  const frames: ((time: number) => void)[] = []
  vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => frames.push(run))
  const view = render(<Headers of="groups" onReorder={() => {}} />)
  const list = view.getByTestId('list')
  list.getBoundingClientRect = () => new DOMRect(0, 0, 240, 200)
  Object.defineProperty(list, 'scrollHeight', { value: 900 })
  Object.defineProperty(list, 'clientHeight', { value: 200 })
  list.scrollTop = 300
  const scrolledAt = async (x: number, y: number) => {
    await send(window, 'pointermove', x, y)
    const before = list.scrollTop
    for (const time of [0, 16, 32]) {
      frames.splice(0).forEach((run) => run(time))
    }
    return list.scrollTop - before
  }
  return { grab: (y: number) => send(view.getByTestId('outer'), 'pointerdown', 100, y), scrolledAt }
}

it('scrolls the list at its edge only while the pointer is over the list', async () => {
  const { grab, scrolledAt } = renderScrolledList()
  await grab(15)

  expect(await scrolledAt(100, 198)).toBeGreaterThan(0)
  expect(await scrolledAt(-300, 198)).toBe(0)
  // Over the chat beside it.
  expect(await scrolledAt(500, 198)).toBe(0)
})

it.each([
  { edge: 'top', start: 20, further: 2, direction: -1 },
  { edge: 'bottom', start: 180, further: 198, direction: 1 }
])(
  'stays where it is when the pointer comes back to a start near the $edge',
  async ({ start, further, direction }) => {
    const { grab, scrolledAt } = renderScrolledList()
    await grab(start)
    await scrolledAt(-300, 100)

    expect(await scrolledAt(100, start)).toBe(0)
    expect(Math.sign(await scrolledAt(100, further))).toBe(direction)
  }
)

it.each(['groups', 'hosts'] as const)(
  'reorders %s only when let go inside the window',
  async (of) => {
    expect(await dragFirstHeader(of, 100)).toBe(1)
    cleanup()
    expect(await dragFirstHeader(of, -10)).toBe(0)
    cleanup()
    expect(await dragFirstHeader(of, -300)).toBe(0)
  }
)

it('leaves the computers as they are when let go where the drag began', async () => {
  const onReorder = vi.fn()
  const view = render(<Headers of="hosts" onReorder={onReorder} />)
  const rows = ['local', 'runtime:b'].map((id) => view.getByTestId(id))
  // Picking one up folds the sections, which moves another header under the pointer.
  await send(rows[1]!, 'pointerdown', 100, 215)
  await send(window, 'pointermove', 100, 20)
  await send(window, 'pointermove', 100, 215)
  await send(window, 'pointerup', 100, 215)
  expect(onReorder).not.toHaveBeenCalled()

  await send(rows[0]!, 'pointerdown', 100, 215)
  await send(window, 'pointermove', 100, 20)
  await send(window, 'pointermove', 100, 215)
  await send(window, 'pointerup', 100, 215)
  expect(onReorder).not.toHaveBeenCalled()
})

it('sends nested workspaces too, as only main knows whether that nesting is saved', async () => {
  useAppStore.setState({ worktreesByRepo: { api: nested }, folderWorkspaces: [] })

  projectGroupWindowDrop.onWindowDrop(released, 'inner')
  dropWorkspacesOutsideWindow(released, nested)
  await act(async () => {})

  const both = ['api::/main', 'api::/child']
  expect(claimed).toEqual([both, both])
})

it.each([true, false])("leaves a bot's workspace with the bot, hidden: %s", (hidden) => {
  publishBots([crew])
  const botOwner = {
    installationId: 'x',
    botId: 'crew',
    how: 'created',
    placement: 'top-level'
  } as const
  useAppStore.setState({
    hideBotCreatedWorkspaces: hidden,
    worktreesByRepo: { api: [worktree('api', 'main', { botOwner })] },
    folderWorkspaces: [crewHome]
  })

  expect(projectGroupWindowDrop.getWindowDropSource('inner').build()).toBeNull()
  publishBots([])
})

it.each([
  { front: 'api::/main', shown: true },
  { front: 'other::/main', shown: false }
])('a group or part of a project shows $front on arrival: $shown', async ({ front, shown }) => {
  const selects: unknown[] = []
  vi.spyOn(window.api.runtime, 'call').mockImplementation(async ({ params }) => {
    selects.push(Object(params).select)
    return { id: '1', ok: false, error: { code: 'unavailable', message: '' } }
  })
  const keys = ['app::/main', 'api::/main', 'other::/main']
  useAppStore.setState({ activeWorktreeId: front, activeWorkspaceExecutionHostId: 'local' })
  setOwned(keys, keys)
  inSecondWindow(MAIN_WINDOW_KEY)

  projectGroupWindowDrop.onWindowDrop(released, 'outer')
  projectWindowDrop.onWindowDrop(released, repo('api', 'inner'))
  await act(async () => {})

  expect(selects).toEqual([shown, shown])
})

it('opens an awake workspace from a second window too', async () => {
  useAppStore.setState({ browserTabsByWorktree: { 'api::/main': [browserTab] } })
  setOwned(
    ['app::/main', 'api::/main', 'folder:notes'],
    ['app::/main', 'api::/main', 'folder:notes']
  )
  inSecondWindow(null)

  projectGroupWindowDrop.onWindowDrop(released, 'outer')
  await act(async () => {})

  expect(claimed[0]?.[0]).toBe('api::/main')
})

it('opens a new window on a workspace that is awake', async () => {
  useAppStore.setState({ browserTabsByWorktree: { 'api::/main': [browserTab] } })
  projectGroupWindowDrop.onWindowDrop(released, 'outer')
  await act(async () => {})

  expect(claimed).toEqual([['api::/main', 'app::/main', 'folder:notes']])
})

it.each([
  {
    name: 'nested groups and what "Hide sleeping" hides, not archived ones or hidden projects',
    groupId: 'outer',
    elsewhere: [],
    moved: ['app::/main', 'api::/main', 'folder:notes']
  },
  {
    name: 'only what is still in this window',
    groupId: 'outer',
    elsewhere: ['app::/main'],
    moved: ['api::/main', 'folder:notes']
  },
  {
    name: 'nothing when all is elsewhere',
    groupId: 'inner',
    elsewhere: ['api::/main'],
    moved: null
  },
  { name: 'nothing for an empty group', groupId: 'empty', elsewhere: [], moved: null }
])('a project group moves $name', async ({ groupId, elsewhere, moved }) => {
  setOwned(elsewhere)
  const outline = projectGroupWindowDrop.getWindowDropSource(groupId).build()
  projectGroupWindowDrop.onWindowDrop(released, groupId)
  await act(async () => {})

  expect(outline?.label ?? null).toEqual(moved && { kind: 'name', name: groupId })
  expect(claimed).toEqual(moved ? [moved] : [])
})

it.each([
  { from: 'main', claims: [], moved: ['project other'] },
  { from: 'a window of the project', claims: ['project'], moved: ['project other'] },
  { from: 'a window with some of it', claims: ['workspace'], moved: ['workspace other::/here'] }
])('a project header dragged from $from moves $moved', ({ from, claims, moved }) => {
  const project = repo('other', null)
  useAppStore.setState({
    worktreesByRepo: { other: [worktree('other', 'here'), worktree('other', 'away')] }
  })
  if (from !== 'main') {
    setOwned(['other::/here'], ['other::/here'])
    inSecondWindow(null)
  }
  if (claims[0] === 'project') {
    const claim = { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'other' } as const
    setWindowOwnershipSnapshot(
      { claims: [{ windowKey: 'win-2', claims: [claim] }], ownerByWorkspace: {} },
      { hydrated: true }
    )
  }

  const items = projectWindowDrop.getWindowDropSource(project).build()?.items
  const names =
    Array.isArray(items) &&
    items.map(({ claim }) => [claim.kind, claim.workspaceKey ?? claim.repoId].join(' '))
  expect(names).toEqual(moved)
})

it('moves a nested workspace under its own header when its parent is in another window', () => {
  const child = worktree('other', 'child', { instanceId: 'child' })
  useAppStore.setState({
    worktreesByRepo: { api: nested, other: [child] },
    worktreeLineageById: {
      [child.id]: {
        worktreeId: child.id,
        worktreeInstanceId: 'child',
        parentWorktreeId: 'api::/main',
        parentWorktreeInstanceId: 'parent',
        origin: 'manual',
        capture: { source: 'manual-action', confidence: 'explicit' },
        createdAt: 1
      }
    }
  })
  setOwned([child.id], [child.id])
  inSecondWindow(null)

  expect(projectWindowDrop.getWindowDropSource(repo('other', null)).build()?.items).toHaveLength(1)
})
