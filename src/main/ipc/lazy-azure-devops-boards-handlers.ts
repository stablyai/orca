import type { Store } from '../persistence/loading-store/store'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

export const AZURE_DEVOPS_BOARDS_IPC_CHANNELS = [
  'azureDevOpsBoards:isAuthenticated',
  'azureDevOpsBoards:listTeams',
  'azureDevOpsBoards:getConfiguration',
  'azureDevOpsBoards:loadBacklog',
  'azureDevOpsBoards:loadBoard',
  'azureDevOpsBoards:loadAssignedWorkItems',
  'azureDevOpsBoards:getWorkItem'
] as const

export function registerLazyAzureDevOpsBoardsHandlers(store: Store): void {
  registerLazyIpcHandleGroup(AZURE_DEVOPS_BOARDS_IPC_CHANNELS, async (ipc) => {
    const { registerAzureDevOpsBoardsHandlers } = await import('./azure-devops-boards')
    registerAzureDevOpsBoardsHandlers(store, ipc)
  })
}
