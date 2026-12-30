import type { UnsavedProfileChanges } from '../../loading-store/profile-writing/unsaved-profile-changes'
import {
  orcadMigrationStagingKey,
  type OrcadMigrationRequestIdentity
} from '../blob-transfer/orcad-migration-staged-file'

/** Which save must land before a migration committed by this process may consume its blobs. */
export class OrcadCommitDurability {
  /** A receipt loaded from disk is durable already and has no entry. */
  private readonly requiredGenerations = new Map<string, number>()

  constructor(
    private readonly changes: Pick<UnsavedProfileChanges, 'generation' | 'durableGeneration'>
  ) {}

  /** Call right after the commit's `scheduleSave`; `generationBefore` is read just before it. */
  recordCommit(migration: OrcadMigrationRequestIdentity, generationBefore: number): void {
    // Suppressed saves never advance generation; only a disk-loaded receipt can prove durability.
    const { generation } = this.changes
    this.requiredGenerations.set(
      orcadMigrationStagingKey(migration),
      generation > generationBefore ? generation : Number.POSITIVE_INFINITY
    )
  }

  /** Require disk durability before consuming blobs a restart might need to retry. */
  confirmDurable(migration: OrcadMigrationRequestIdentity): boolean {
    const key = orcadMigrationStagingKey(migration)
    const required = this.requiredGenerations.get(key)
    if (required === undefined) {
      return true
    }
    if (this.changes.durableGeneration < required) {
      return false
    }
    this.requiredGenerations.delete(key)
    return true
  }
}
