import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

export function botMovesFolder(): string {
  return join(getProfileUserDataPath(), 'bot-moves')
}

/** A move's own folder beside the profile: its records, and the package on its way out or in. */
export function botMoveFolder(moveId: string): string {
  return join(botMovesFolder(), moveId)
}
