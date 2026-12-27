import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  connectViaClaude,
  disconnect,
  getStatus,
  refuseKeyUnderClaude,
  selectWorkspace,
  testConnection
} from '../../linear/claude-mcp/linear-connection'
import { connect } from '../../linear/accounts/linear-account-client'
import type { LinearConnectArgs } from '#shared/linear/workspace-types'
import { _resetPreflightCache } from '../../preflight/agent-detection'
import { normalizeWorkspaceId, normalizeWorkspaceSelection } from './ipc-args'
import { registerLinearIssueHandlers } from './issue-handlers'
import { registerLinearProjectHandlers } from './project-handlers'
import { registerLinearCustomViewHandlers } from './custom-view-handlers'
import { registerLinearTeamHandlers } from './team-handlers'

export function registerLinearHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('linear:connect', async (_event, args: LinearConnectArgs) => {
    const { viaClaude, apiKey } = { viaClaude: undefined, apiKey: undefined, ...args }
    if (viaClaude === true) {
      return connectViaClaude()
    }
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      return { ok: false, error: 'Invalid API key' }
    }
    const result = (await refuseKeyUnderClaude()) ?? (await connect(apiKey.trim()))
    if (result.ok) {
      _resetPreflightCache()
    }
    return result
  })

  ipc.handle('linear:disconnect', async (_event, args?: { workspaceId?: string }) => {
    await disconnect(normalizeWorkspaceId(args?.workspaceId))
    _resetPreflightCache()
  })

  ipc.handle('linear:selectWorkspace', async (_event, args: { workspaceId: string }) => {
    const workspaceId = normalizeWorkspaceSelection(args?.workspaceId)
    if (!workspaceId) {
      return getStatus()
    }
    return selectWorkspace(workspaceId)
  })

  ipc.handle('linear:status', async () => {
    return getStatus()
  })

  ipc.handle('linear:testConnection', async (_event, args?: { workspaceId?: string }) => {
    return testConnection(normalizeWorkspaceId(args?.workspaceId))
  })

  registerLinearIssueHandlers(ipc)
  registerLinearProjectHandlers(ipc)
  registerLinearCustomViewHandlers(ipc)
  registerLinearTeamHandlers(ipc)
}
