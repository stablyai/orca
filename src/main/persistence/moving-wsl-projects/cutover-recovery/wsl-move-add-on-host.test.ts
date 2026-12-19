import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OrcadMigrationManifest } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import {
  ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY,
  ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  assertOrcadMigrationManifestDigest,
  computeOrcadMigrationManifestSha256
} from '../../../orcad/migration/orcad-migration-manifest-digest'
import { prepareOrcadMigrationCatalog } from '../../migrating-orcad-catalog/catalog-commit/orcad-catalog-records'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import type { WslMoveHost } from '../execution/wsl-move-driver-ports'
import { addWslMovedProjectsOnHost } from './wsl-move-add-on-host'

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-add-on-host-'))
})
afterEach(() => {
  resetWslMoveDesktopRewriteStoresForTests()
  rmSync(userDataPath, { recursive: true, force: true })
})

const group = (id: string, parentGroupId: string | null): ProjectGroup => ({
  id,
  name: id,
  parentPath: null,
  parentGroupId,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
})

/** A finished move of these projects, whose folder sits in a group nested in another. */
function finishedMove(): WslMoveCutover {
  const move = wslMoveCutoverFixture(
    'move-1',
    'retained',
    {},
    {
      repoIds: ['repo-old', 'repo-taken'],
      folderWorkspaceIds: ['folder-old']
    }
  )
  const { manifestSha256: _old, ...unsigned } = {
    ...move.manifest,
    payload: {
      ...move.manifest.payload,
      projectGroups: [group('group', 'parent'), group('parent', null)]
    }
  }
  const manifestSha256 = computeOrcadMigrationManifestSha256(unsigned)
  return { ...move, manifestSha256, manifest: { ...unsigned, manifestSha256 } }
}

function fakeHost(staged: OrcadMigrationManifest[]): WslMoveHost {
  // The host has the folder's parent group but none of the moved rows.
  const hostState = getDefaultPersistedState('/home/dev')
  hostState.projectGroups.push(group('parent', null))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Add on host reads only these members.
  return {
    environmentId: 'wsl:Ubuntu',
    name: 'Ubuntu',
    distroGuid: 'new-guid',
    capabilities: [
      ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY,
      ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY
    ],
    readHolding: async () => ({
      repoIds: ['other'],
      folderWorkspaceIds: [],
      highestGeneration: 0,
      repos: [{ id: 'other', path: '/home/dev/repo-taken' }],
      projectGroupIds: ['parent']
    }),
    catalog: {
      stage: async (manifest: OrcadMigrationManifest) => {
        // As the host's RPC boundary and import check it.
        assertOrcadMigrationManifestDigest(manifest)
        prepareOrcadMigrationCatalog(manifest, hostState)
        staged.push(manifest)
        return {
          state: 'staged',
          migrationId: manifest.migrationId,
          manifestSha256: manifest.manifestSha256,
          stagedAt: ''
        }
      },
      readState: async () => {
        throw new Error('unused')
      },
      abort: async () => {
        throw new Error('unused')
      }
    },
    commitWithBlobs: async (manifest: OrcadMigrationManifest) => ({
      state: 'committed',
      migrationId: manifest.migrationId,
      manifestSha256: manifest.manifestSha256,
      receipt: { migrationId: manifest.migrationId }
    })
  } as unknown as WslMoveHost
}

describe('Add on host for a moved project with no row here', () => {
  it('puts it back on the host under the ids it moved with, so its sessions resolve', async () => {
    seedWslMoveCutover(userDataPath, finishedMove())
    const staged: OrcadMigrationManifest[] = []
    const result = await addWslMovedProjectsOnHost(
      userDataPath,
      'Ubuntu',
      ['repo:repo-old', 'folder:folder-old', 'repo:repo-taken'],
      { connectHost: async () => fakeHost(staged), now: () => new Date(0) }
    )
    expect(result).toEqual({
      outcome: 'added',
      added: ['repo:repo-old', 'folder:folder-old'],
      onHostElsewhere: ['repo:repo-taken']
    })
    expect(staged).toHaveLength(1)
    const [manifest] = staged
    expect(manifest.payload.repositories.map(({ id }) => id)).toEqual(['repo-old'])
    expect(manifest.payload.folderWorkspaces.map(({ id }) => id)).toEqual(['folder-old'])
    // The host already has `parent`; only the folder's own group goes with it.
    expect(manifest.payload.projectGroups.map(({ id }) => id)).toEqual(['group'])
    expect(manifest.source).toMatchObject({ distro: 'Ubuntu', distroGuid: 'new-guid' })
  })
})
