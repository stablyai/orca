import { ipcRenderer } from 'electron'
import {
  CLOUD_BOTS_IPC_CHANNELS,
  type CloudBotsOp,
  type CloudBotsParams,
  type CloudBotsResult,
  type CloudBotsStatus,
  type CloudBotsValue
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'

/** Desktop only. Orca Cloud Bots through main, which holds the bots token. */
export type CloudBotsApi = {
  status: () => Promise<CloudBotsStatus>
  call: <K extends CloudBotsOp>(
    op: K,
    params: CloudBotsParams<K>
  ) => Promise<CloudBotsResult<CloudBotsValue<K>>>
}

export const cloudBotsApi: CloudBotsApi = {
  status: () => ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.status),
  call: (op, params) => ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.call, { op, params })
}
