// What the WSL move left behind on this install, for the gates that retire the mover: counts and
// states only, from in-memory rows, the cached journal scan and one capped record read (E9).
import type { Store } from '../persistence/loading-store/store'
import { isLocalWslMoveRow } from '../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { scanWslMoveCutovers } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { readWslMovedChatRecordFile } from '../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record'
import { lastWslMovedRowPurgeOutcome } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-moved-row-purge-outcome'
import {
  bucketWslUsageCount,
  type WslUsageSnapshotProps
} from '../../shared/telemetry/schemas/telemetry-wsl-usage-event-schemas'

export type WslUsageMoveState = Pick<
  WslUsageSnapshotProps,
  | 'moved_rows_retained'
  | 'move_journal_readable'
  | 'move_journals_unfinished'
  | 'moved_chat_record'
  | 'moved_row_purge'
>

export async function gatherWslUsageMoveState(
  store: Pick<Store, 'getRepos' | 'getFolderWorkspaces'>,
  userDataPath: string
): Promise<WslUsageMoveState> {
  const retained = [...store.getRepos(), ...store.getFolderWorkspaces()].filter(
    (row) => row.orcadRetained && isLocalWslMoveRow(row)
  ).length
  let unfinished: number | null
  try {
    unfinished = scanWslMoveCutovers(userDataPath).filter(
      (cutover) => cutover.phase !== 'retained'
    ).length
  } catch {
    unfinished = null
  }
  const record = await readWslMovedChatRecordFile(userDataPath)
  const purge = lastWslMovedRowPurgeOutcome()
  return {
    moved_rows_retained: bucketWslUsageCount(retained),
    move_journal_readable: unfinished !== null,
    ...(unfinished === null ? {} : { move_journals_unfinished: bucketWslUsageCount(unfinished) }),
    moved_chat_record: 'failure' in record ? record.failure : record.absent ? 'missing' : 'ok',
    ...(purge ? { moved_row_purge: purge } : {})
  }
}
