// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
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
import { projectGroupWindowDrop } from './sidebar-window-drop'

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
// oxlint-enable typescript/consistent-type-assertions

function setOwned(workspaceKeys: readonly string[]): void {
  const ownerByWorkspace = Object.fromEntries(
    workspaceKeys.map((key) => [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key), 'win-2'])
  )
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace }, { hydrated: true })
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
      call: async ({ params }: { params: { items: { workspaceKey: string }[] } }) => {
        claimed.push(params.items.map(({ workspaceKey }) => workspaceKey))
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
    projectGroupById: new Map(
      ['outer', 'empty'].map((id, tabOrder) => [id, { parentGroupId: null, tabOrder }])
    ),
    onCommitProjectGroupTabOrder: onReorder,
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
