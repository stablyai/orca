import type { LinearWorkspaceSelection } from '../../../../shared/linear/workspace-types'
import {
  connect as connectLinear,
  disconnect as disconnectLinear,
  getStatus as getLinearStatus,
  selectWorkspace as selectLinearWorkspace,
  testConnection as testLinearConnection,
  type LinearStatusOptions
} from '../../../linear/accounts/linear-account-client'

export class RuntimeLinearConnectionCommands {
  async linearConnect(apiKey: string): ReturnType<typeof connectLinear> {
    return connectLinear(apiKey)
  }

  async linearDisconnect(workspaceId?: string): Promise<{ ok: true }> {
    await disconnectLinear(workspaceId)
    return { ok: true }
  }

  async linearSelectWorkspace(
    workspaceId: LinearWorkspaceSelection,
    options?: LinearStatusOptions
  ): ReturnType<typeof getLinearStatus> {
    return selectLinearWorkspace(workspaceId, options)
  }

  async linearStatus(options?: LinearStatusOptions): ReturnType<typeof getLinearStatus> {
    return getLinearStatus(options)
  }

  async linearTestConnection(workspaceId?: string): ReturnType<typeof testLinearConnection> {
    return testLinearConnection(workspaceId)
  }
}
