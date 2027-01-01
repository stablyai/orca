import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Toaster } from '@/components/ui/sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { PROJECTS_SECTION_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { showWslAutoMoveNotices } from './wsl-move-auto-move-notice'
import { followWslMoveOrchestratorStatus } from './wsl-move-orchestrator-status'
import WslMovedProjectsSection from '../after-move/WslMovedProjectsSection'

const DISTRO = 'Ubuntu-24.04'
const WORKSPACE = `r1::\\\\wsl.localhost\\${DISTRO}\\home\\dev\\storefront`
const record: WslMoveOrchestratorRecord = {
  distro: DISTRO,
  state: { kind: 'done', migrationId: 'm1' },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0,
  notice: { kind: 'moved', migrationId: 'm1' }
}

const chat = (id: string, label: string, sortOrder: number): Tab => ({
  id,
  entityId: id,
  groupId: 'g1',
  worktreeId: WORKSPACE,
  contentType: 'agent-session',
  label,
  customLabel: null,
  color: null,
  sortOrder,
  createdAt: 0
})
const chats = [chat('c1', 'Fix the checkout total', 0), chat('c2', 'Add a test for refunds', 1)]
const project = {
  kind: 'repo',
  id: 'r1',
  displayName: 'storefront',
  path: WORKSPACE.slice(4),
  distro: DISTRO
} as const

function Stage(): React.JSX.Element {
  const folded = useAppStoreKey('collapsedGroups', (groups) =>
    groups.has(PROJECTS_SECTION_GROUP_KEY)
  )
  return (
    <>
      <div className="h-[400px] w-[260px] bg-worktree-sidebar text-worktree-sidebar-foreground">
        {folded ? null : <WslMovedProjectsSection />}
      </div>
      <div className="h-[180px]" />
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function showNotice(
  frame: HTMLElement,
  show = () => showWslAutoMoveNotices([record])
): Promise<HTMLElement> {
  show()
  await wait(400)
  const toaster = frame.ownerDocument.querySelector<HTMLElement>('[data-sonner-toaster]')
  if (!toaster) {
    throw new Error('The notice never appeared')
  }
  // The toaster is fixed to the viewport corner; pin it inside the frame.
  Object.assign(toaster.style, {
    position: 'absolute',
    top: '560px',
    left: '8px',
    right: 'auto',
    bottom: 'auto'
  })
  await wait(400)
  return toaster
}

const noticeWith = (tabs: Tab[]) =>
  defineFixture({
    width: 440,
    store: { wslMovedProjects: [project], unifiedTabsByWorktree: { [WORKSPACE]: tabs } },
    render: () => <Stage />,
    interact: async (frame) => {
      await showNotice(frame)
    }
  })

export const noChat = noticeWith([])
export const oneChat = noticeWith(chats.slice(0, 1))
export const severalChats = noticeWith(chats)

const noticeOf = (shown: Partial<WslMoveOrchestratorRecord>) =>
  defineFixture({
    width: 440,
    render: () => <Stage />,
    interact: async (frame) => {
      await showNotice(frame, () => showWslAutoMoveNotices([{ ...record, ...shown }]))
    }
  })

export const movedInParts = noticeOf({
  state: { kind: 'done', migrationId: 'm1', nextCheckAt: 1 },
  notice: { kind: 'moved', migrationId: 'm1', later: 3 }
})

export const movedInPartsByUser = noticeOf({
  state: { kind: 'done', migrationId: 'm1', nextCheckAt: 1 },
  notice: { kind: 'moved', migrationId: 'm1', later: 3, byUser: true }
})

/** After Orca's own move, and after the user's own, which has no other notice. */
export const unlistedWorkspaces = noticeOf({
  unlistedWorkspaces: { names: ['checkout-fix', 'search-index', 'refunds', 'dark-mode'] }
})
export const unlistedWorkspaceOnly = noticeOf({
  notice: undefined,
  unlistedWorkspaces: { names: ['checkout-fix'] }
})

/** The window's order after the move's reload: the notice first, the chats after it. */
export const chatsLoadedAfterNotice = defineFixture({
  width: 440,
  render: () => <Stage />,
  interact: async (frame) => {
    Object.assign(window.api.wslMove, {
      onOrchestratorStatus: () => () => undefined,
      listOrchestrator: async () => [record]
    })
    const toaster = await showNotice(frame, () => void followWslMoveOrchestratorStatus())
    if (toaster.innerText.includes('Show chat')) {
      throw new Error('No chat has loaded yet')
    }
    useAppStore.setState({
      wslMovedProjects: [project],
      unifiedTabsByWorktree: { [WORKSPACE]: chats }
    })
    await wait(600)
    if (!toaster.innerText.includes('Show chats')) {
      throw new Error('The notice does not mention the chats')
    }
  }
})

/** Projects folded, the section folded, a page without a sidebar: the button undoes all three. */
export const showChatsClicked = defineFixture({
  width: 440,
  store: {
    wslMovedProjects: [project],
    unifiedTabsByWorktree: { [WORKSPACE]: chats },
    collapsedGroups: new Set([PROJECTS_SECTION_GROUP_KEY]),
    wslMovedSectionCollapsed: true,
    sidebarOpen: false,
    sidebarBody: 'agents',
    activeView: 'settings'
  },
  render: () => <Stage />,
  interact: async (frame) => {
    const toaster = await showNotice(frame)
    toaster.querySelector<HTMLElement>('[data-action]')?.click()
    await wait(600)
    const { sidebarOpen, sidebarBody, activeView } = useAppStore.getState()
    if (!sidebarOpen || sidebarBody !== 'workspaces' || activeView !== 'terminal') {
      throw new Error('The sidebar is still hidden')
    }
    if (!frame.querySelector('[data-testid="wsl-moved-chat"]')?.checkVisibility()) {
      throw new Error('The chats are still hidden')
    }
    if (!toaster.querySelector('[data-sonner-toast]')) {
      throw new Error('The notice went away before OK')
    }
  }
})
