import type { LinearWorkspaceSelection } from '../../../../shared/linear/workspace-types'
import type { LinearConnectionChoice } from '#shared/linear/connection-choice'
import { connect as connectLinear } from '../../../linear/accounts/linear-account-client'
import {
  chooseConnection,
  connectViaClaude,
  disconnect as disconnectLinear,
  getStatus as getLinearStatus,
  refuseKeyUnderClaude,
  selectWorkspace as selectLinearWorkspace,
  testConnection as testLinearConnection
} from '../../../linear/claude-mcp/linear-connection'

export class RuntimeLinearConnectionCommands {
  async linearConnect(apiKey: string): ReturnType<typeof connectLinear> {
    return (await refuseKeyUnderClaude()) ?? connectLinear(apiKey)
  }

  async linearConnectViaClaude(): ReturnType<typeof connectLinear> {
    return connectViaClaude()
  }

  async linearChooseConnection(choice: LinearConnectionChoice): ReturnType<typeof getLinearStatus> {
    return chooseConnection(choice)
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
