import type { LinearWorkspaceSelection } from '../../../../shared/linear/workspace-types'
import {
  connect as connectLinear,
  disconnect as disconnectLinear,
  getStatus as getLinearStatus,
  selectWorkspace as selectLinearWorkspace,
  testConnection as testLinearConnection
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
    workspaceId: LinearWorkspaceSelection
  ): ReturnType<typeof getLinearStatus> {
    return selectLinearWorkspace(workspaceId)
  }

  async linearStatus(): ReturnType<typeof getLinearStatus> {
    return getLinearStatus()
  }

  async linearTestConnection(workspaceId?: string): ReturnType<typeof testLinearConnection> {
    return testLinearConnection(workspaceId)
  }
}
