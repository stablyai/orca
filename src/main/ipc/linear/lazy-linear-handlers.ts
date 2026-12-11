import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import type { LinearConnectionStatus } from '../../../shared/linear/workspace-types'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const LINEAR_IPC_CHANNELS = [
  'linear:connect',
  'linear:disconnect',
  'linear:selectWorkspace',
  'linear:status',
  'linear:testConnection',
  'linear:searchIssues',
  'linear:listIssues',
  'linear:createIssue',
  'linear:getIssue',
  'linear:updateIssue',
  'linear:addIssueComment',
  'linear:issueComments',
  'linear:listProjects',
  'linear:createProject',
  'linear:getProject',
  'linear:listProjectIssues',
  'linear:listCustomViews',
  'linear:getCustomView',
  'linear:listCustomViewIssues',
  'linear:listCustomViewProjects',
  'linear:listTeams',
  'linear:teamStates',
  'linear:teamLabels',
  'linear:teamMembers'
] as const

const DISCONNECTED_LINEAR_STATUS: LinearConnectionStatus = {
  connected: false,
  viewer: null,
  workspaces: [],
  activeWorkspaceId: null,
  selectedWorkspaceId: null,
  credentialProtection: null
}

async function hasAnyLinearCredentialFileOnDisk(): Promise<boolean> {
  const orcaDir = join(homedir(), '.orca')
  const candidates = [
    join(orcaDir, 'linear-workspaces.json'),
    join(orcaDir, 'linear-token.enc'),
    join(orcaDir, 'linear-viewer.json'),
    join(orcaDir, 'linear-tokens')
  ]
  const results = await Promise.all(
    candidates.map((path) =>
      access(path)
        .then(() => true)
        .catch(() => false)
    )
  )
  return results.some(Boolean)
}

export function registerLazyLinearHandlers(): void {
  const nonStatusChannels = LINEAR_IPC_CHANNELS.filter((ch) => ch !== 'linear:status')
  let handlersLoaded: Promise<void> | null = null
  const ensureLinearHandlers = (): Promise<void> =>
    (handlersLoaded ??= import('./register-handlers').then(({ registerLinearHandlers }) => {
      for (const ch of LINEAR_IPC_CHANNELS) {
        ipcMain.removeHandler(ch)
      }
      registerLinearHandlers(ipcMain)
    }))

  registerLazyIpcHandleGroup(nonStatusChannels, async (ipc) => {
    const { registerLinearHandlers } = await import('./register-handlers')
    ipcMain.removeHandler('linear:status')
    registerLinearHandlers(ipc)
  })

  // Fast-path status probes on Linear-unconnected profiles without loading the Linear SDK graph.
  ipcMain.removeHandler('linear:status')
  ipcMain.handle('linear:status', async () => {
    if (!(await hasAnyLinearCredentialFileOnDisk())) {
      return DISCONNECTED_LINEAR_STATUS
    }
    await ensureLinearHandlers()
    const { getStatus } = await import('../../linear/accounts/linear-account-client')
    return getStatus()
  })
}
