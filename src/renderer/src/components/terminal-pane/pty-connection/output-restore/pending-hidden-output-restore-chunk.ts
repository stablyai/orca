import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

export type PendingHiddenOutputRestoreChunk = Omit<PtyDataMeta, 'background' | 'droppedOutput'> & {
  data: string
  /** How many host images had arrived when this chunk did. */
  imagesBefore?: number
}
