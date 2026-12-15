import { describe, expect, it } from 'vitest'
import type { TopodMigrationManifest } from '../../../../shared/topod-migration/topod-migration-manifest'
import { TOPOD_MIGRATION_MANIFEST_VERSION } from '../../../../shared/topod-migration/topod-migration-manifest-validation'
import {
  assertWslMoveManifestFits,
  WSL_MOVE_MANIFEST_REQUEST_BUDGET_BYTES,
  wslMoveManifestRequestBytes
} from './wsl-move-manifest-budget'

function manifestOfRequestBytes(requestBytes: number): TopodMigrationManifest {
  const manifest: TopodMigrationManifest = {
    version: TOPOD_MIGRATION_MANIFEST_VERSION,
    migrationId: '',
    createdAt: '2026-08-30T12:00:00.000Z',
    source: {
      kind: 'local-wsl',
      distro: 'Ubuntu',
      scopeRepoIds: [],
      scopeFolderWorkspaceIds: [],
      generation: 1
    },
    payload: { repositories: [], projectGroups: [], folderWorkspaces: [] },
    manifestSha256: 'sha'
  }
  const migrationId = 'm'.repeat(requestBytes - wslMoveManifestRequestBytes(manifest))
  return { ...manifest, migrationId }
}

describe('assertWslMoveManifestFits', () => {
  it('reads the refused size above the limit for a state just over the budget', () => {
    const manifest = manifestOfRequestBytes(WSL_MOVE_MANIFEST_REQUEST_BUDGET_BYTES + 1)
    expect(wslMoveManifestRequestBytes(manifest)).toBe(WSL_MOVE_MANIFEST_REQUEST_BUDGET_BYTES + 1)
    expect(() => assertWslMoveManifestFits(manifest)).toThrow('(751 KB, limit 750 KB)')
  })
})
