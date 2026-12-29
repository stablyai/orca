import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import type { SidebarThread } from '../thread-record'
import {
  FOLDER,
  FOLDER_GROUP,
  OPEN_THREADS,
  REPOS,
  WORKTREES
} from './unified-thread-list-fixture-data'
import UnifiedThreadList from './UnifiedThreadList'
import { NO_UNIFIED_THREADS, useUnifiedThreads } from './unified-threads-store'

const WSL = '\\\\wsl.localhost\\Ubuntu\\home\\me'

/** `shop` and `long` are inside WSL; `orca` is on C: with one workspace inside the distro. */
const PATHS: Record<string, string> = {
  orca: 'C:\\src\\orca',
  shop: `${WSL}\\storefront`,
  long: `${WSL}\\long`
}
const repos: Repo[] = REPOS.map((repo) => ({ ...repo, path: PATHS[repo.id] ?? repo.path }))
const worktreesByRepo: Record<string, Worktree[]> = Object.fromEntries(
  Object.entries(WORKTREES).map(([id, worktrees]) => [
    id,
    worktrees.map((worktree) => ({
      ...worktree,
      path:
        worktree.displayName === 'search-index'
          ? `${WSL}\\search-index`
          : `${PATHS[id]}\\${worktree.displayName}`
    }))
  ])
)

const inSameProject = (repo: Repo): Repo =>
  repo.id === 'long'
    ? repo
    : {
        ...repo,
        kind: 'git',
        gitRemoteIdentity: {
          canonicalKey: 'github.com/acme/shop',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/acme/shop.git'
        }
      }

/** The fixtures' own thread, in this file's copy of its workspace. */
const placed = (thread: SidebarThread): SidebarThread => ({
  ...thread,
  repo: repos.find(({ id }) => id === thread.worktree.repoId) ?? null,
  worktree:
    worktreesByRepo[thread.worktree.repoId]?.find(({ id }) => id === thread.worktree.id) ??
    thread.worktree
})

function list(
  view: Partial<UnifiedSidebarView>,
  { threads = false, offline = true, width = 300, sameRemote = false } = {}
) {
  const open = OPEN_THREADS.filter(({ tab }) =>
    threads ? ['totals', 'cards'].includes(tab.id) : tab.id === 'totals'
  ).map(placed)
  return defineFixture({
    width,
    setup: () => {
      stubBots([])
      const front = worktreesByRepo.orca[0]
      useAppStore.setState({
        repos: sameRemote ? repos.map(inSameProject) : repos,
        worktreesByRepo,
        projectGroups: [{ ...FOLDER_GROUP, parentPath: `${WSL}\\billing` }],
        folderWorkspaces: [{ ...FOLDER, folderPath: `${WSL}\\billing` }],
        collapsedGroups: new Set<string>(),
        wslBridgeOffline: offline,
        activeView: 'terminal',
        activeWorktreeId: front.id,
        activeWorkspaceKey: worktreeWorkspaceKey(front.id),
        settings: {
          ...getDefaultSettings('/home/test'),
          experimentalUnifiedSidebar: true,
          unifiedSidebarView: { workspaces: false, ...view }
        }
      })
      useUnifiedThreads.setState({
        ...NO_UNIFIED_THREADS,
        actions: {
          open: () => {},
          archive: () => {},
          restore: () => {},
          remove: () => {},
          snooze: async () => true,
          wake: () => {}
        },
        threadPanes: new Map(open.map(({ paneKey }) => [paneKey, 'open'])),
        threads: open
      })
    },
    // The marks of the two WSL projects' headings load on first use.
    interact: async (frame) => {
      const missing = () =>
        ['shop', 'long'].some((id) => {
          const heading = frame.querySelector(`[data-thread-list-row$="repo:${id}"]`)
          return heading && !heading.querySelector('[data-repo-wsl-bridge-offline]')
        })
      for (let tries = 0; offline && missing() && tries < 50; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    },
    render: () => (
      <div className="flex h-120 flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
        <ConfirmationDialogProvider>
          <UnifiedThreadList />
        </ConfirmationDialogProvider>
      </div>
    )
  })
}

/** The same GitHub repo on C:, which has the heading, and inside the distro. */
export const twoCopies = list({}, { threads: true, sameRemote: true })
export const twoCopiesNoWslThread = list({}, { sameRemote: true })
export const ungrouped = list({ threadGroupBy: 'none' })
export const ungroupedWithThread = list({ threadGroupBy: 'none' }, { threads: true })
export const ungroupedOnline = list({ threadGroupBy: 'none' }, { offline: false })
export const byProject = list({}, { threads: true })
export const byProjectOnline = list({}, { threads: true, offline: false })
export const byStatus = list({ threadGroupBy: 'agent-status' })
export const narrow = list({}, { threads: true, width: 220 })
export const narrowUngrouped = list({ threadGroupBy: 'none' }, { threads: true, width: 220 })
