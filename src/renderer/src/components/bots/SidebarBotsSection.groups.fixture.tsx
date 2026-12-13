// The Bots section with two bot groups: each group one row of faces, its members under it while
// open, then the bots in no group.
import { useEffect } from 'react'
import { setSidebarKeyboardPreview } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { getBotGroupOpenKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'

const bot = (id: string, name: string, mascot: BotMascotId, sidebarOrder: number): Bot => ({
  id,
  name,
  hostId: 'local',
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  agent: 'claude',
  avatar: mascotAvatar(mascot),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: `home-${id}`,
  sidebarOrder,
  createdAt: 1,
  updatedAt: 1
})

const group = (id: string, name: string, memberIds: string[], sidebarOrder: number): BotGroup => ({
  id,
  name,
  hostId: 'local',
  revision: 1,
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  createdAt: 1,
  members: memberIds.map((botId) => ({ botId, sessionId: `${id}-${botId}` })),
  replyMode: { kind: 'all' },
  sidebarOrder
})

const BOTS = [
  bot('research-lead', 'Research lead', 'B1', 1),
  bot('web-scout', 'Web scout', 'G1', 2),
  bot('paper-reader', 'Paper reader', 'L2', 3),
  bot('fact-checker', 'Fact checker', 'M1', 4),
  bot('release-manager', 'Release manager', 'H1', 6),
  bot('changelog-writer', 'Changelog writer', 'E1', 7),
  bot('qa-runner', 'QA runner', 'H2', 8),
  bot('inbox-triage', 'Inbox triage', 'N1', 9),
  bot('daily-planner', 'Daily planner', 'P3', 10)
]
const GROUPS = [
  group(
    'group-research',
    'Research team',
    ['research-lead', 'web-scout', 'paper-reader', 'fact-checker'],
    0
  ),
  group('group-release', 'Release crew', ['release-manager', 'changelog-writer', 'qa-runner'], 5)
]
const UNREAD = new Set(['web-scout', 'changelog-writer'])

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()))

async function waitFor<T>(find: () => T | null): Promise<T> {
  for (let frame = 0; frame < 120; frame += 1) {
    const found = find()
    if (found) {
      return found
    }
    await nextFrame()
  }
  throw new Error('The Bots section never listed its rows')
}

/** Drags Inbox triage onto the middle of Release crew's row and holds it there, before the drop. */
async function holdTriageOverReleaseCrew(frame: HTMLElement): Promise<void> {
  const handle = await waitFor(() =>
    frame.querySelector<HTMLElement>(
      '[data-bot-sidebar-entry="local/inbox-triage"] [data-project-group-header-drag-handle]'
    )
  )
  const target = await waitFor(() =>
    frame.querySelector<HTMLElement>('[data-bot-group-drop-target="local/group-release"]')
  )
  const pointer = (type: string, x: number, y: number): PointerEvent =>
    new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y
    })
  const from = handle.getBoundingClientRect()
  const x = from.left + from.width / 2
  handle.dispatchEvent(pointer('pointerdown', x, from.top + from.height / 2))
  await nextFrame()
  window.dispatchEvent(pointer('pointermove', x, from.top))
  await nextFrame()
  const to = target.getBoundingClientRect()
  window.dispatchEvent(pointer('pointermove', x, to.top + to.height / 2))
  await nextFrame()
  await nextFrame()
}

function groupsFixture(
  width: number,
  openGroupId: string | null,
  interact?: (frame: HTMLElement) => Promise<void>
) {
  return defineFixture({
    width,
    store: {
      folderWorkspaces: [...BOTS, ...GROUPS].map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`,
          isUnread: UNREAD.has(owner.id)
        })
      ),
      ...(openGroupId ? { collapsedGroups: new Set([getBotGroupOpenKey(openGroupId)]) } : {})
    },
    setup: () => stubBots(BOTS, undefined, { results: { 'bots.groups.list': { groups: GROUPS } } }),
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-sidebar py-2 text-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    ),
    ...(interact ? { interact } : {})
  })
}

/** Every group folded: one row each, a member's unread on its strip, the bots in no group below. */
export const folded = groupsFixture(261, null)

/** Research team open: its four bots one step in under it; Release crew stays one row. */
export const groupOpen = groupsFixture(261, 'local/group-research')

const roomHome = 'folder:fw-group-research'

function PreviewMember(): React.ReactNode {
  useEffect(() => {
    setSidebarKeyboardPreview({
      from: { worktreeId: roomHome, executionHostId: 'local' },
      worktreeId: 'folder:fw-web-scout',
      executionHostId: 'local',
      botEntryKey: 'local/web-scout'
    })
    return () => setSidebarKeyboardPreview(null)
  }, [])
  return groupOpen.render()
}

/** Holding Next from the open room highlights Web scout alone. */
export const memberPreview = defineFixture({
  ...groupOpen,
  store: {
    ...groupOpen.store,
    activeView: 'terminal',
    activeWorkspaceKey: roomHome,
    activeWorkspaceExecutionHostId: 'local',
    activeGroupIdByWorktree: { [roomHome]: 'tabs' },
    groupsByWorktree: {
      [roomHome]: [
        makeTabGroup({ id: 'tabs', worktreeId: roomHome, activeTabId: 'room', tabOrder: ['room'] })
      ]
    },
    unifiedTabsByWorktree: {
      [roomHome]: [
        makeUnifiedTab({
          id: 'room',
          worktreeId: roomHome,
          groupId: 'tabs',
          contentType: 'room',
          entityId: 'group-research'
        })
      ]
    }
  },
  render: () => <PreviewMember />,
  interact: async (frame) => {
    await waitFor(() => {
      const active = frame.querySelectorAll('[data-worktree-card-active="primary"]')
      return active.length === 1 &&
        active[0]?.closest('[data-bot-sidebar-entry]')?.getAttribute('data-bot-sidebar-entry') ===
          'local/web-scout'
        ? active[0]
        : null
    })
  }
})

/** The sidebar's narrowest width with a group open: the strips slim down. */
export const narrow = groupsFixture(220, 'local/group-research')

/** Inbox triage dragged onto Release crew's row: the row a drop would join takes the highlight. */
export const dropOnGroup = groupsFixture(261, null, holdTriageOverReleaseCrew)
