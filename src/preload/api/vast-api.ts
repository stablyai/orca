import type { VastInstanceListResult, VastKeySaveResult } from '#shared/vast/vast-instance-types'

/** Window-only reads of the user's Vast.ai instances; see main/ipc/vast-instances-ipc.ts. */
export type VastApi = {
  hasKey: () => Promise<boolean>
  /** Stored encrypted on this computer; there is no call that reads it back. */
  saveKey: (args: { key: string }) => Promise<VastKeySaveResult>
  clearKey: () => Promise<void>
  listInstances: () => Promise<VastInstanceListResult>
}
