import type { AppState } from '@/store/types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WindowOwnershipSnapshot } from '#shared/window-ownership/window-claims'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useWslBridgeDistroRegistry } from '../wsl-bridge-distro-registry'
import { WslBridgeOfflineWorkspaceStrip } from './WslBridgeOfflineWorkspaceStrip'

const DISTRO = 'Ubuntu'
const PATH = `\\\\wsl.localhost\\${DISTRO}\\home\\me\\billing-service`

const WSL_HOST: AppState['runtimeEnvironments'][number] = {
  id: 'w',
  name: DISTRO,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: '',
  orcadDeployment: { kind: 'wsl', distro: DISTRO, localPort: 1, remotePort: 1 }
}

const MAIN_WINDOW: WindowOwnershipSnapshot = { claims: [], ownerByWorkspace: {} }
const PROJECT_WINDOW: WindowOwnershipSnapshot = {
  claims: [{ windowKey: 'w2', claims: [{ kind: 'project', hostId: 'local', repoId: 'r' }] }],
  ownerByWorkspace: {}
}

const strip = ({
  width = 720,
  wsl1 = false,
  path = PATH,
  worktreePath = path,
  settingOn = true,
  statuses = {},
  runsWslGit = false,
  distro = DISTRO,
  serverFilesMissing = false,
  hasHost = false,
  secondWindow = false,
  installed = true,
  open = false,
  terminal
}: {
  width?: number
  wsl1?: boolean
  path?: string
  worktreePath?: string
  settingOn?: boolean
  statuses?: Record<string, WslHostStatus>
  runsWslGit?: boolean
  distro?: string
  serverFilesMissing?: boolean
  hasHost?: boolean
  secondWindow?: boolean
  installed?: boolean
  open?: boolean
  terminal?: 'running' | 'gone'
} = {}) => {
  const store: Partial<AppState> = {
    repos: [{ id: 'r', path, displayName: 'billing-service', badgeColor: '#6366f1', addedAt: 1 }],
    wslBridgeOffline: true,
    wslHostsAcceptNewWork: true,
    wslHostStatuses: statuses,
    tabsByWorktree: {
      [`r::${worktreePath}`]: [
        {
          id: 't1',
          ptyId: 'p1',
          worktreeId: `r::${worktreePath}`,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    ptyIdsByTabId: terminal ? { t1: ['p1'] } : {},
    ...(hasHost ? { runtimeEnvironments: [WSL_HOST] } : {}),
    ...(serverFilesMissing ? { wslHostServerFiles: 'missing' as const } : {}),
    settings: {
      ...getDefaultSettings('/home/me'),
      experimentalWslHosts: settingOn,
      ...(runsWslGit ? { localWindowsRuntimeDefault: { kind: 'wsl', distro } } : {})
    }
  }
  return defineFixture({
    width,
    store,
    setup: () => {
      Object.assign(window.api.runtimeEnvironments, { wslHosts: {} })
      Object.assign(window.api.pty, { hasPty: async () => terminal === 'running' })
      // The page stays warm between fixtures, so the main window resets it.
      Object.assign(window.api, {
        ownership: secondWindow
          ? { windowKey: 'w2', windowKind: 'project' }
          : { windowKey: 'main', windowKind: 'main' }
      })
      setWindowOwnershipSnapshot(secondWindow ? PROJECT_WINDOW : MAIN_WINDOW, { hydrated: true })
      const key = distro.toLowerCase()
      useWslBridgeDistroRegistry.setState({
        checked: true,
        registry: {
          registered: new Set(installed ? [key] : ['debian']),
          wsl1: new Set(wsl1 ? [key] : [])
        }
      })
    },
    interact: (frame) => {
      if (open) {
        const buttons = [...frame.querySelectorAll('button')]
        buttons.at(-1)?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      }
    },
    render: () => (
      <div className="flex flex-col bg-background">
        <div className="h-24" />
        <WslBridgeOfflineWorkspaceStrip worktreeId={`r::${worktreePath}`} />
      </div>
    )
  })
}

export const move = strip()
export const terminalStillRuns = strip({ terminal: 'running' })
export const terminalGone = strip({ terminal: 'gone' })
export const terminalStillRunsNarrow = strip({ terminal: 'running', width: 320 })
export const moveSecondWindow = strip({ secondWindow: true })
export const notInstalled = strip({ installed: false })
export const moveNarrow = strip({ width: 320 })
export const wsl1 = strip({ wsl1: true })
export const wsl1WithHost = strip({ wsl1: true, hasHost: true })
const LONG = 'Ubuntu 24.04 company development image'
export const wsl1LongNarrow = strip({
  wsl1: true,
  width: 320,
  distro: LONG,
  path: `\\\\wsl.localhost\\${LONG}\\home\\me\\app`
})
export const hostsTurnedOff = strip({ settingOn: false })
export const hostsTurnedOffNotInstalled = strip({ settingOn: false, installed: false })
export const hostsTurnedOffWindowsDrive = strip({
  settingOn: false,
  installed: false,
  path: `\\\\wsl.localhost\\${DISTRO}\\mnt\\c\\src\\app`
})
const REMOVAL_PENDING: Record<string, WslHostStatus> = {
  w: {
    environmentId: 'w',
    distro: DISTRO,
    state: 'closed',
    detail: null,
    removalPending: true
  }
}
export const removalUnfinished = strip({ statuses: REMOVAL_PENDING })
export const windowsDrive = strip({ path: `\\\\wsl.localhost\\${DISTRO}\\mnt\\c\\src\\app` })
export const driveProjectWorkspace = strip({ path: 'C:\\src\\app', worktreePath: PATH })
export const driveProjectWorkspaceNotInstalled = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  runsWslGit: true,
  installed: false
})
export const driveProjectWorkspaceMove = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  runsWslGit: true
})
export const driveProjectWorkspaceMoveNarrow = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  runsWslGit: true,
  hasHost: true,
  width: 320
})
export const driveProjectWorkspaceWsl1 = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  runsWslGit: true,
  wsl1: true
})
export const driveProjectWorkspaceHostsOff = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  settingOn: false
})
export const driveProjectWorkspaceHostsOffNotInstalled = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  settingOn: false,
  installed: false
})
export const driveProjectWorkspaceRemovalUnfinished = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  statuses: REMOVAL_PENDING
})
export const driveProjectWorkspaceNoServerFiles = strip({
  path: 'C:\\src\\app',
  worktreePath: PATH,
  serverFilesMissing: true
})
export const menuOpen = strip({ open: true })
