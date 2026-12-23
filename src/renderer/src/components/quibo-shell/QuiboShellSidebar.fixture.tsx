import type { ComponentFixture } from '../../component-fixtures/component-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import {
  AGENT_STORE,
  agentSnapshot,
  fixtureTab,
  HEALTH,
  ORG,
  pairedStore,
  selectComputer,
  settled,
  shell,
  stubShell,
  waitFor
} from './quibo-shell.test-fixture'

const LEAD_ORG = { ...ORG, runningAgentsCount: 1 }
const project = (name: string) => ({
  id: name,
  name,
  branch: null,
  liveSessions: 0,
  repo: { remote: null, path: `/work/${name}` }
})
const SNAPSHOT: QuiboOrgSnapshot = {
  ...agentSnapshot(LEAD_ORG, []),
  unread: [],
  projects: ['robots', 'shop', 'warehouse-inventory-and-shipping-service'].map(project)
}

const checkout = (id: string, displayName: string, isMainWorktree: boolean): Worktree =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
  ({
    id,
    repoId: 'robots',
    path: isMainWorktree ? '/work/robots' : `/work/trees/${displayName}`,
    branch: 'refs/heads/main',
    displayName,
    isMainWorktree,
    isArchived: false,
    lastActivityAt: 1
  }) as Worktree

const BOTS = [
  { id: 'release', name: 'Release Manager' },
  { id: 'docs', name: 'Docs Keeper', paused: true }
].map((bot): Bot => ({
  hostId: 'local',
  folder: bot.id,
  folderWorkspaceId: `fw-${bot.id}`,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1,
  ...bot
}))
const HOMES = BOTS.map(
  (bot) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these fields
    ({
      id: bot.folderWorkspaceId,
      name: bot.name,
      folderPath: `/bots/${bot.id}`,
      projectGroupId: 'bots',
      isArchived: false
    }) as FolderWorkspace
)

const STORE: ComponentFixture['store'] = {
  ...AGENT_STORE,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shell reads only these fields
  repos: [{ id: 'robots', path: '/work/robots', displayName: 'robots' } as Repo],
  folderWorkspaces: HOMES,
  worktreesByRepo: {
    robots: [checkout('robots', 'robots', true), checkout('spike', 'gripper-spike', false)]
  },
  tabsByWorktree: {
    robots: [
      fixtureTab({
        id: 'lead',
        worktreeId: 'robots',
        name: 'acme-robotics-lead',
        launchAgent: 'claude'
      })
    ],
    // The same name on a workspace made for a task is no standing agent.
    spike: [fixtureTab({ id: 'spike', worktreeId: 'spike', name: 'acme-robotics-lead' })]
  },
  ptyIdsByTabId: { lead: ['pty-lead'], spike: ['pty-spike'] }
}

function sidebarShell(
  interact: ComponentFixture['interact'],
  { bots = BOTS, store = STORE, snapshot = SNAPSHOT, width = 1100 } = {}
): ComponentFixture {
  return {
    ...shell(async () => [LEAD_ORG], interact, width, store),
    setup: () => {
      stubShell(async () => [LEAD_ORG], snapshot, HEALTH, { 'bots.list': { bots } })()
      publishBots(bots)
    }
  }
}

const ready = async (): Promise<void> => {
  await settled()
  await waitFor('[data-testid="quibo-sidebar-app"]')
}

export const sidebarLists = sidebarShell(ready)
export const sidebarListsNarrow = sidebarShell(ready, { width: 640 })
export const sidebarOnlyRealAgents = sidebarShell(ready, {
  bots: [],
  store: { ...STORE, tabsByWorktree: {}, ptyIdsByTabId: {}, folderWorkspaces: [] }
})
export const sidebarUnread = sidebarShell(
  async () => {
    await settled()
    await selectComputer('all')
    await waitFor('[data-testid="quibo-sidebar-agents"] .text-status-warning-text')
  },
  {
    bots: [],
    store: { ...pairedStore(false), ...STORE, folderWorkspaces: [] },
    snapshot: { ...SNAPSHOT, unread: ['projects'], projects: [] }
  }
)
export const sidebarOpensApp = sidebarShell(async () => {
  await ready()
  document.querySelectorAll<HTMLElement>('[data-testid="quibo-sidebar-app"]')[1].click()
  await waitFor('[data-quibo-app-back]')
})
export const sidebarAgentsScreen = sidebarShell(async () => {
  await ready()
  ;(await waitFor('[data-testid="quibo-nav-agents"]')).click()
  await waitFor('[data-testid="quibo-standing-agent"]')
})
export const sidebarNewAgent = sidebarShell(async () => {
  await ready()
  ;(await waitFor('[data-testid="quibo-sidebar-new-agent"]')).click()
  await waitFor('[data-bot-dialog-name]')
})
