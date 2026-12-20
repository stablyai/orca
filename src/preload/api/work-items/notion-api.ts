import type {
  NotionConnectArgs,
  NotionConnectionStatus,
  NotionConnectResult
} from '../../../shared/notion/notion-types'

export type NotionApi = {
  connect: (args: NotionConnectArgs) => Promise<NotionConnectResult>
  disconnect: () => Promise<void>
  status: () => Promise<NotionConnectionStatus>
  readStatus: () => Promise<NotionConnectionStatus>
  testConnection: () => Promise<NotionConnectResult>
}
