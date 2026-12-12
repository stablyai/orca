import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { CustomGatewayUpdate } from '../../../shared/custom-gateway/custom-gateway'
import { readCustomGateway, writeCustomGateway } from '../../custom-gateway/custom-gateway-config'

export function registerCustomGatewayHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('customGateway:get', () => readCustomGateway())
  ipc.handle('customGateway:save', (_event, update: CustomGatewayUpdate) =>
    writeCustomGateway(update)
  )
}
