/** Writes re-keyed saved state to a profile that isn't loaded, in one transaction. */
import {
  prepareProfileProjectDomainChanges,
  type ProfileProjectDomainChanges
} from '../../orca-profiles/project-transfer/profile-project-domain-changes'
import {
  readProfileProjectTransferState,
  writeProfileProjectDomainChanges
} from '../../orca-profiles/project-transfer/profile-project-domain-state'
import { migrateProfileProjectTransferParticipant } from '../../orca-profiles/project-transfer/profile-project-transfer-migration'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { WSL_DRIVE_UNC_STATE_DISPOSITIONS } from '../../../shared/wsl-move/wsl-drive-unc-state-dispositions'
import type { SavedStateRekey } from './saved-state-rekey'

export function commitSavedStateRekey(
  deps: { profileId: string; profileUserDataPath: string },
  rekey: (saved: PersistedState) => SavedStateRekey,
  /** Journals the ids first: a crash after the commit finds none left to re-key. */
  beforeCommit: (worktreeIds: ReadonlyMap<string, string>) => void
): void {
  const read = readProfileProjectTransferState(deps.profileId, deps.profileUserDataPath)
  const snapshot =
    read.revision === undefined
      ? migrateProfileProjectTransferParticipant(deps.profileId, deps.profileUserDataPath, read)
      : read
  if (snapshot.revision === undefined || !snapshot.documents) {
    throw new Error('wsl_drive_unc_profile_not_sqlite')
  }
  const { state, worktreeIds } = rekey(snapshot.state)
  beforeCommit(worktreeIds)
  // Only the rewritten fields, from their stored documents: nothing else is reserialized.
  const values: Record<string, unknown> = Object.fromEntries(
    snapshot.documents.map((document) => [document.domain, document.value])
  )
  for (const field of Object.keys(WSL_DRIVE_UNC_STATE_DISPOSITIONS)) {
    if (isStateKey(field, state) && state[field] !== snapshot.state[field]) {
      values[field] = state[field]
    }
  }
  const changes: ProfileProjectDomainChanges = prepareProfileProjectDomainChanges(
    snapshot.revision,
    snapshot.documents,
    values
  )
  if (changes.replacements.length > 0) {
    writeProfileProjectDomainChanges(deps.profileId, deps.profileUserDataPath, changes)
  }
}

function isStateKey<T extends object>(field: string, state: T): field is Extract<keyof T, string> {
  return Object.hasOwn(state, field)
}
