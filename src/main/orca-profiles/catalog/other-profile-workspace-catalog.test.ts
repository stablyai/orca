import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createDefaultLocalOrcaProfile,
  ORCA_PROFILE_INDEX_SCHEMA_VERSION,
  type OrcaProfileIndex
} from '#shared/orca-profiles/orca-profiles'
import { getOrcaProfileDataFile, getOrcaProfileIndexPath } from '../profile-storage-paths'
import { readOtherProfileWorkspaceCatalog } from './other-profile-workspace-catalog'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('other profile workspace catalog', () => {
  it('keeps malformed inactive profile state unreadable for history GC', () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-profile-catalog-'))
    temporaryDirectories.push(userDataPath)
    const active = createDefaultLocalOrcaProfile(1)
    const inactive = { ...createDefaultLocalOrcaProfile(2), id: 'inactive-profile' }
    const index: OrcaProfileIndex = {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: active.id,
      profiles: [active, inactive]
    }
    writeFileSync(getOrcaProfileIndexPath(userDataPath), JSON.stringify(index), 'utf8')
    const inactiveDirectory = join(userDataPath, 'profiles', inactive.id)
    mkdirSync(inactiveDirectory, { recursive: true })
    writeFileSync(
      getOrcaProfileDataFile(inactive.id, userDataPath),
      JSON.stringify({ worktreeMeta: [] }),
      'utf8'
    )

    expect(readOtherProfileWorkspaceCatalog(userDataPath)).toEqual({
      ids: new Set(),
      repoIds: new Set(),
      unreadableProfiles: 1
    })
  })
})
