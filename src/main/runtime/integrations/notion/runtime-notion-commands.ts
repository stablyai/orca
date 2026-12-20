import type { NotionConnectArgs } from '../../../../shared/notion/notion-types'
import { connect, disconnect, getStatus, testConnection } from '../../../notion/client'

export class RuntimeNotionCommands {
  async notionConnect(args: NotionConnectArgs): ReturnType<typeof connect> {
    return connect(args)
  }

  async notionDisconnect(): Promise<{ ok: true }> {
    await disconnect()
    return { ok: true }
  }

  async notionStatus(): Promise<ReturnType<typeof getStatus>> {
    return getStatus()
  }

  async notionReadStatus(): Promise<ReturnType<typeof getStatus>> {
    return getStatus()
  }

  async notionTestConnection(): ReturnType<typeof testConnection> {
    return testConnection()
  }
}
