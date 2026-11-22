import { ipcRenderer } from 'electron'
import {
  CLOUD_BOTS_IPC_CHANNELS,
  type CloudBotsOp,
  type CloudBotsParams,
  type CloudBotsResult,
  type CloudBotsValue,
  type CloudBotWorkspaceOpened
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'

/** Desktop only. Orca Cloud Bots through main, which holds the bots token. */
export type CloudBotsApi = {
  call: <K extends CloudBotsOp>(
    op: K,
    params: CloudBotsParams<K>
  ) => Promise<CloudBotsResult<CloudBotsValue<K>>>
  /** Wake and pair a workspace the caller has taken over (operate + active takeover). */
  openWorkspace: (target: {
    runId: string
    workspaceId: string
  }) => Promise<CloudBotsResult<CloudBotWorkspaceOpened>>
  renewWorkspaceLease: (target: {
    runId: string
    workspaceId: string
  }) => Promise<CloudBotsResult<true>>
}

export const cloudBotsApi: CloudBotsApi = {
  call: (op, params) => ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.call, { op, params }),
  openWorkspace: (target) => ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.openWorkspace, target),
  renewWorkspaceLease: (target) =>
    ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.renewWorkspaceLease, target)
}
