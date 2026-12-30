import { useRef } from 'react'
import type { AppState } from '@/store/types'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { makeWorktree } from '../../worktree-card-slot-fixture-seeds'
import { WorktreeListShortcutKeyboard } from '../navigation/WorktreeListShortcutKeyboard'
import WorktreeList from '../listing/WorktreeList'

const NOW = 1_796_900_000_000
const WSL = '\\\\wsl.localhost\\Ubuntu\\home\\me\\billing-service'
const repos: Repo[] = [
  { id: 'wsl', path: WSL, displayName: 'billing-service', badgeColor: '#6366f1', addedAt: 1 },
  { id: 'win', path: 'C:\\src\\website', displayName: 'website', badgeColor: '#22c55e', addedAt: 2 }
]
const workspace = (repo: Repo, name: string, isPinned = false): Worktree => ({
  ...makeWorktree({ id: `${repo.id}::${repo.path}\\${name}`, name, agents: [] }, NOW),
  repoId: repo.id,
  path: `${repo.path}\\${name}`,
  isPinned
})

function List(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor | null>(null)
  return (
    <div className="flex h-72 flex-col bg-worktree-sidebar">
      <WorktreeList visible scrollOffsetRef={scrollOffsetRef} scrollAnchorRef={scrollAnchorRef} />
    </div>
  )
}

/** The same GitHub repo on C: and inside the distro shares one heading. */
const inSameProject = (repo: Repo): Repo => ({
  ...repo,
  kind: 'git',
  gitRemoteIdentity: {
    canonicalKey: 'github.com/acme/shop',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/acme/shop.git'
  }
})

const list = (
  groupBy: AppState['groupBy'],
  {
    pinned = false,
    width = 300,
    sameRemote = false
  }: { pinned?: boolean; width?: number; sameRemote?: boolean } = {}
) =>
  defineFixture({
    width,
    store: {
      groupBy,
      repos: sameRemote ? repos.toReversed().map(inSameProject) : repos,
      worktreesByRepo: {
        wsl: [workspace(repos[0], 'fix-login', pinned), workspace(repos[0], 'add-export')],
        win: [workspace(repos[1], 'new-header')]
      },
      wslBridgeOffline: true,
      wslHostsAcceptNewWork: true,
      settings: { ...getDefaultSettings('/home/me'), experimentalWslHosts: true }
    },
    setup: () => {
      Object.assign(window.api.runtimeEnvironments, { wslHosts: {} })
      useWslBridgeDistroRegistry.setState({
        checked: true,
        registry: { registered: new Set(['ubuntu']), wsl1: new Set() }
      })
    },
    // The rows are virtual and their marks load on first use.
    interact: async (frame) => {
      for (
        let tries = 0;
        !frame.querySelector('[data-repo-wsl-bridge-offline]') && tries < 100;
        tries++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    },
    render: () => (
      <ConfirmationDialogProvider>
        <WorktreeListShortcutKeyboard>
          <List />
        </WorktreeListShortcutKeyboard>
      </ConfirmationDialogProvider>
    )
  })

export const byProject = list('repo')
export const byProjectTwoCopies = list('repo', { sameRemote: true })
export const byProjectPinned = list('repo', { pinned: true })
export const byStatus = list('workspace-status')
export const ungrouped = list('none')
export const ungroupedNarrow = list('none', { width: 220 })
