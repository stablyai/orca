import type { DistroWorktreeMoveCheck } from '#shared/wsl-move/distro-worktree-move-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { useWslBridgeDistroRegistry } from '../wsl-move/wsl-bridge-distro-registry'
import { WslDriveWorktreeMoveCard } from './WslDriveWorktreeMoveCard'
import { WslDriveWorktreeMoveDialog } from './WslDriveWorktreeMoveDialog'
import { WslDriveWorktreeMoveNoticeView } from './WslDriveWorktreeMoveNotice'

const settings = { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' as const } }
const worktrees: Extract<DistroWorktreeMoveCheck, { canMove: true }>[] = [
  {
    path: '/home/alex/orca/workspaces/billing/invoice-export',
    canMove: true,
    branch: 'refs/heads/alex/invoice-export',
    commit: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0',
    targetPath: 'C:\\Users\\alex\\orca\\workspaces\\billing\\invoice-export',
    onlyInOldFolder: { names: ['node_modules/', 'dist/', '.env'], total: 3 }
  },
  {
    path: '/home/alex/orca/workspaces/billing/bisect-ledger',
    canMove: true,
    branch: null,
    commit: 'd4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2c3',
    targetPath: 'C:\\Users\\alex\\orca\\workspaces\\billing\\bisect-ledger-2',
    onlyInOldFolder: { names: [], total: 0 }
  }
]
const plan = {
  outcome: 'checked' as const,
  distro: 'Ubuntu',
  worktrees,
  chats: [
    { path: worktrees[0].path, name: 'Fix CSV escaping', isOpen: false },
    { path: worktrees[0].path, name: null, isOpen: false }
  ],
  nestedCheckouts: ['/home/alex/orca/workspaces/billing/invoice-export/vendor/ledger']
}
const card = (
  shown: React.ComponentProps<typeof WslDriveWorktreeMoveCard>['plan'],
  runsWindowsGit = false
) => (
  <WslDriveWorktreeMoveCard
    projectId="p"
    plan={shown}
    runsWindowsGit={runsWindowsGit}
    isChecking={false}
    hasOtherBlockers={false}
    offersLineEndings
    onCheck={async () => {}}
    onResultCleared={() => {}}
  />
)

export const canMove = defineFixture({ width: 640, store: settings, render: () => card(plan) })

export const canMoveOnWindowsGit = defineFixture({
  width: 640,
  store: settings,
  render: () => card(plan, true)
})

export const blocked = defineFixture({
  width: 640,
  store: settings,
  render: () =>
    card({
      ...plan,
      worktrees: [
        { path: worktrees[0].path, canMove: false, blocker: { kind: 'uncommitted-changes' } },
        { path: worktrees[1].path, canMove: false, blocker: { kind: 'lfs' } }
      ],
      chats: [{ path: worktrees[0].path, name: 'Fix CSV escaping', isOpen: true }]
    })
})

const gitBlocked = {
  ...plan,
  worktrees: [
    { path: worktrees[0].path, canMove: false, blocker: { kind: 'uncommitted-changes' } },
    {
      path: "/home/alex/Kim's work/ledger fixes",
      canMove: false,
      blocker: { kind: 'operation-in-progress', operation: 'merge' }
    },
    { path: '/home/alex/detached', canMove: false, blocker: { kind: 'unsaved-commits' } },
    { path: '/home/alex/locked', canMove: false, blocker: { kind: 'locked' } },
    {
      path: '/home/alex/outer',
      canMove: false,
      blocker: { kind: 'worktree-inside', path: '/home/alex/outer/tmp/inner' }
    },
    { path: worktrees[1].path, canMove: false, blocker: { kind: 'lfs' } },
    { path: '/home/alex/with-modules', canMove: false, blocker: { kind: 'submodules' } },
    { path: '/home/alex/gone', canMove: false, blocker: { kind: 'folder-missing' } }
  ],
  chats: [{ path: worktrees[0].path, name: 'Fix CSV escaping', isOpen: true }]
} satisfies React.ComponentProps<typeof WslDriveWorktreeMoveCard>['plan']

const needsGit = (wslBridgeOffline: boolean) =>
  defineFixture({
    width: 640,
    store: {
      settings: { ...settings.settings, experimentalWslHosts: true },
      wslBridgeOffline,
      wslHostsAcceptNewWork: true
    },
    setup: () => {
      Object.assign(window.api.runtimeEnvironments, { wslHosts: {} })
      useWslBridgeDistroRegistry.setState({
        checked: true,
        registry: { registered: new Set(['ubuntu']), wsl1: new Set() }
      })
    },
    render: () => card(gitBlocked)
  })
export const needsGitOffline = needsGit(true)
export const needsGitOnline = needsGit(false)

export const distroStopped = defineFixture({
  width: 640,
  store: settings,
  render: () => card({ outcome: 'distro-stopped', distro: 'Ubuntu' })
})

const dialog = () => (
  <WslDriveWorktreeMoveDialog
    projectId="p"
    plan={plan}
    runsWindowsGit={false}
    offersLineEndings
    onCancel={() => {}}
    onNotMoved={() => {}}
  />
)

export const confirmation = defineFixture({ width: 900, store: settings, render: dialog })

export const confirmationEnd = defineFixture({
  width: 900,
  store: settings,
  render: dialog,
  interact: () => document.querySelector('[role=dialog]')?.scrollTo(0, 10_000)
})

export const afterRestart = defineFixture({
  width: 640,
  store: settings,
  render: () => (
    <WslDriveWorktreeMoveNoticeView
      notice={{ kind: 'moved', migrationId: 'm', distro: 'Ubuntu', worktrees }}
      runsWindowsGit={false}
      onDismiss={() => {}}
    />
  )
})

export const keptNewFolder = defineFixture({
  width: 640,
  store: settings,
  render: () => (
    <WslDriveWorktreeMoveNoticeView
      notice={{
        kind: 'not-given-back',
        migrationId: 'm',
        distro: 'Ubuntu',
        worktrees: [{ ...worktrees[0], hasNewFolder: true, branchIsBack: true }]
      }}
      runsWindowsGit={false}
      onDismiss={() => {}}
    />
  )
})

export const lineEndingsNotSet = defineFixture({
  width: 640,
  store: settings,
  render: () => (
    <WslDriveWorktreeMoveNoticeView
      notice={{
        kind: 'moved',
        migrationId: 'm',
        distro: 'Ubuntu',
        worktrees: [worktrees[1]],
        lineEndingsNotSet: true,
        lineEndingsNotSetIn: ['C:\\Users\\dev\\acme-web']
      }}
      runsWindowsGit
      onDismiss={() => {}}
    />
  )
})

export const notGivenBack = defineFixture({
  width: 640,
  store: settings,
  render: () => (
    <WslDriveWorktreeMoveNoticeView
      notice={{
        kind: 'not-given-back',
        migrationId: 'm',
        distro: 'Ubuntu',
        worktrees: [{ ...worktrees[0], hasNewFolder: true }]
      }}
      runsWindowsGit={false}
      onDismiss={() => {}}
    />
  )
})
