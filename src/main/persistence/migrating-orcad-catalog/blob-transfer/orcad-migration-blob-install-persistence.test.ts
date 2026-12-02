import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import { ORCA_E2E_WSL_MOVE_DESTINATION_ENV } from '../../../orcad/migration/orcad-migration-wsl-destination'
import {
  movedPaneHistorySessionId,
  orcadMigrationTerminalHistoryKey
} from '../terminal-history/orcad-terminal-history-installer'
import { OrcadMigrationBlobInstallPersistence } from './orcad-migration-blob-install-persistence'
import { getOrcadMigrationReceivedBlobPath } from './orcad-migration-blob-staging'

const checkpoint = {
  snapshotAnsi: 'moved screen',
  scrollbackAnsi: 'moved scrollback',
  rehydrateSequences: '',
  cwd: null,
  cols: 80,
  rows: 24,
  modes: {
    bracketedPaste: false,
    mouseTracking: false,
    applicationCursor: false,
    alternateScreen: false
  },
  scrollbackLines: 1,
  checkpointedAt: '2026-11-30T00:00:00.000Z'
}

describe('OrcadMigrationBlobInstallPersistence terminal history', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-moved-history-'))
    vi.stubEnv(ORCA_E2E_WSL_MOVE_DESTINATION_ENV, '1')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  // #53168: the install moved off the event loop, so a pane's first start must wait for it.
  it('has the moved session restorable and its blob consumed once the install settles', async () => {
    const migration = { migrationId: `migration-${randomUUID()}`, manifestSha256: 'a'.repeat(64) }
    const worktreeId = `repo::${join(root, 'workspace')}`
    const tabId = `tab-${randomUUID()}`
    const paneKey = makePaneKey(tabId, randomUUID())
    const blob = getOrcadMigrationReceivedBlobPath(root, migration, {
      blobKind: 'terminal-history',
      key: orcadMigrationTerminalHistoryKey(paneKey)
    })
    mkdirSync(dirname(blob), { recursive: true })
    writeFileSync(
      blob,
      JSON.stringify({
        version: 1,
        paneKey,
        cwd: '/home/me/project',
        cols: 80,
        rows: 24,
        checkpoint
      })
    )
    const persistence = new OrcadMigrationBlobInstallPersistence({
      state: {
        orcadMigrationImportReceipts: [migration],
        workspaceSession: { tabsByWorktree: { [worktreeId]: [{ id: tabId }] } },
        folderWorkspaces: []
      },
      orcadMigrationBlobRoot: root,
      orcadTerminalRestoreHints: {},
      paneShellPath: () => '/bin/bash',
      deferredShellHistoryWorktreeIds: new Set<string>(),
      writeGeneration: 0,
      lastDurableWriteGeneration: 0,
      orcadMigrationCommitWriteGenerations: new Map<string, number>()
    } as unknown as ConstructorParameters<typeof OrcadMigrationBlobInstallPersistence>[0])

    // Load and repeated state queries may all trigger it; they share one install.
    persistence.installPendingOrcadMigrationReceivedBlobs()
    persistence.installPendingOrcadMigrationReceivedBlobs()
    await persistence.whenOrcadMigrationTerminalHistoryInstalled()

    const sessionId = movedPaneHistorySessionId(worktreeId, paneKey)
    expect(new HistoryReader(getDaemonHistoryDir()).probeRestorableHistory(sessionId)).toEqual({
      status: 'restorable',
      sessionId
    })
    const sessionDir = join(getDaemonHistoryDir(), getHistorySessionDirName(sessionId))
    expect(JSON.parse(readFileSync(join(sessionDir, 'checkpoint.json'), 'utf8'))).toEqual({
      ...checkpoint,
      cwd: '/home/me/project'
    })
    expect(readdirSync(sessionDir).sort()).toEqual(['checkpoint.json', 'meta.json'])
    expect(existsSync(blob)).toBe(false)
  })
})
