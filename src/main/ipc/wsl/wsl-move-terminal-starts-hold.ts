import { settlePtyStarts } from '../pty/spawn/pty-starts-in-progress'
import { wslMoveJournalKey } from '../../../shared/wsl-move/wsl-move-cutover'

const START_WAIT_MS = 20_000
/** A start that never ends must not hold Orca's own moves for ever. */
const MAX_BUSY_LOOKS = 3
const busyLooks = new Map<string, number>()

/** Orca's own move looks again later while a terminal is still starting; the user's own goes on. */
export async function holdForTerminalStarts(
  workspaceIds: readonly string[],
  distro: string,
  automatic: boolean
): Promise<string[]> {
  const starting = await settlePtyStarts(workspaceIds, START_WAIT_MS)
  if (!automatic) {
    return []
  }
  const key = wslMoveJournalKey(distro)
  const looks = starting.length > 0 ? (busyLooks.get(key) ?? 0) + 1 : 0
  if (looks === 0 || looks >= MAX_BUSY_LOOKS) {
    busyLooks.delete(key)
    if (looks > 0) {
      console.warn(`[wsl-move] A terminal start did not end in ${looks} looks; moving anyway`)
    }
    return []
  }
  busyLooks.set(key, looks)
  return starting
}
