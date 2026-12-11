import { ipcRenderer } from 'electron'
import {
  CLOUD_BOTS_IPC_CHANNELS,
  type RendererCloudBotsOp,
  type CloudBotsParams,
  type CloudBotsResult,
  type CloudBotsValue,
  type CloudBotTakeoverEnded,
  type CloudBotWorkspaceOpened
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'

/** Desktop only. Orca Cloud Bots through main, which holds the bots token. */
export type CloudBotsApi = {
  call: <K extends RendererCloudBotsOp>(
    op: K,
    params: CloudBotsParams<K>,
    /** `callId` makes the call cancellable with `cancel`. */
    options?: { callId?: string }
  ) => Promise<CloudBotsResult<CloudBotsValue<K>>>
  /** Aborts the in-flight call made with this `callId`; it then answers `cancelled`. */
  cancel: (callId: string) => Promise<void>
  /**
   * Wake and pair a workspace the caller has taken over (operate + active takeover), or with
   * `sandboxId` their kept old disk after a handback, read-only (`open_saved_work`).
   */
  openWorkspace: (target: {
    runId: string
    workspaceId: string
    sandboxId?: string
  }) => Promise<CloudBotsResult<CloudBotWorkspaceOpened>>
  /** A taken-over workspace's session was closed because the takeover ended. */
  onTakeoverEnded: (listener: (event: CloudBotTakeoverEnded) => void) => () => void
  /** The connector's advertised features from its last answer; null before any. */
  features: () => Promise<string[] | null>
}

export const cloudBotsApi: CloudBotsApi = {
  call: (op, params, options) =>
    ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.call, {
      op,
      params,
      ...(options?.callId ? { callId: options.callId } : {})
    }),
  cancel: (callId) => ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.cancel, callId),
  openWorkspace: (target) => ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.openWorkspace, target),
  features: () => ipcRenderer.invoke(CLOUD_BOTS_IPC_CHANNELS.features),
  onTakeoverEnded: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: CloudBotTakeoverEnded): void =>
      listener(payload)
    ipcRenderer.on(CLOUD_BOTS_IPC_CHANNELS.takeoverEnded, handler)
    return () => ipcRenderer.removeListener(CLOUD_BOTS_IPC_CHANNELS.takeoverEnded, handler)
  }
}
