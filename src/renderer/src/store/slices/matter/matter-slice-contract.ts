import type { MatterConnectionStatus } from '../../../../../shared/matter/matter-types'

export type MatterSlice = {
  matterStatus: MatterConnectionStatus
  matterStatusChecked: boolean
  matterStatusContextKey: string | null
  checkMatterConnection: (force?: boolean) => Promise<void>
}
