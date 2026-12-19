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
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { ORCAD_MIGRATION_MANIFEST_VERSION } from '../../../../shared/orcad-migration/orcad-migration-manifest-validation'
import type { OrcadMigrationImportReceipt } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { directoryFsyncSupported } from '../../../filesystem/directory-fsync-support.test-support'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import { ORCA_E2E_WSL_MOVE_DESTINATION_ENV } from '../../../orcad/migration/orcad-migration-wsl-destination'
import { claimMovedPaneHistorySession } from '../../../runtime/session-lifecycle/projection/moved-pane-history-claim'
import {
  movedPaneHistorySessionId,
  orcadMigrationTerminalHistoryKey
} from '../terminal-history/orcad-terminal-history-installer'
import { OrcadTerminalRestoreHintStore } from '../terminal-history/orcad-terminal-restore-hint-store'
import { OrcadMigrationBlobInstallPersistence } from './orcad-migration-blob-install-persistence'
import { getOrcadMigrationReceivedBlobPath } from './orcad-migration-blob-staging'

/** fsyncs and removals in call order, so the test can tell what was durable before the blob went. */
const syscalls: { op: 'fsync' | 'rm'; path: string }[] = []

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        await sync()
        syscalls.push({ op: 'fsync', path: String(args[0]) })
      }
      return handle
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      await actual.rm(...args)
      syscalls.push({ op: 'rm', path: String(args[0]) })
    }
  }
})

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

function importReceipt(): OrcadMigrationImportReceipt {
  return {
    version: ORCAD_MIGRATION_MANIFEST_VERSION,
    migrationId: `migration-${randomUUID()}`,
    manifestSha256: 'a'.repeat(64),
    source: {
      kind: 'local-wsl',
      distro: 'Ubuntu',
      scopeRepoIds: [],
      scopeFolderWorkspaceIds: [],
      generation: 1
    },
    importedAt: '2026-11-30T00:00:00.000Z',
    repositoryIds: [],
    projectGroupIds: [],
    folderWorkspaceIds: []
  }
}

function terminalTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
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

  // #53168: the history must be durable before its blob goes, and a first start must wait for it.
  it('makes the moved session durable before deleting its blob, and a first start claims it', async () => {
    const migration = importReceipt()
    const worktreeId = `repo::${join(root, 'workspace')}`
    const tabId = `tab-${randomUUID()}`
    const leafId = randomUUID()
    const paneKey = makePaneKey(tabId, leafId)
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
    const tab = terminalTab(tabId, worktreeId)
    const defaults = getDefaultPersistedState(root)
    const runtime: ConstructorParameters<typeof OrcadMigrationBlobInstallPersistence>[0] = {
      state: {
        ...defaults,
        orcadMigrationImportReceipts: [migration],
        workspaceSession: { ...defaults.workspaceSession, tabsByWorktree: { [worktreeId]: [tab] } }
      },
      orcadMigrationBlobRoot: root,
      orcadTerminalRestoreHints: new OrcadTerminalRestoreHintStore(root),
      paneShellPath: () => '/bin/bash',
      deferredShellHistoryWorktreeIds: new Set<string>(),
      writeGeneration: 0,
      lastDurableWriteGeneration: 0,
      orcadMigrationCommitWriteGenerations: new Map<string, number>()
    }
    const persistence = new OrcadMigrationBlobInstallPersistence(runtime)
    const historyRoot = getDaemonHistoryDir()
    const directoryFsync = directoryFsyncSupported(historyRoot)
    syscalls.length = 0

    persistence.installPendingOrcadMigrationReceivedBlobs()
    const claimed = await claimMovedPaneHistorySession({
      worktreeId,
      tab: { parentTabId: tabId, leafId },
      session: runtime.state.workspaceSession,
      resolveLaunchScope: async () => ({ connectionId: null }),
      store: persistence
    })

    const sessionId = movedPaneHistorySessionId(worktreeId, paneKey)
    expect(claimed.sessionId).toBe(sessionId)
    const sessionDir = join(historyRoot, getHistorySessionDirName(sessionId))
    const firstSteps = [
      ...new Set(
        syscalls.flatMap(({ op, path }) => {
          if (op === 'rm') {
            return path === blob ? ['blob removed'] : []
          }
          if (path === historyRoot || path === sessionDir) {
            return [path === historyRoot ? 'history root' : 'session folder']
          }
          const name = basename(path)
          return ['checkpoint.json', 'meta.json'].filter((file) => name.startsWith(file))
        })
      )
    ]
    expect(firstSteps).toEqual(
      directoryFsync
        ? ['checkpoint.json', 'session folder', 'meta.json', 'history root', 'blob removed']
        : ['checkpoint.json', 'meta.json', 'blob removed']
    )
    expect(JSON.parse(readFileSync(join(sessionDir, 'checkpoint.json'), 'utf8'))).toEqual({
      ...checkpoint,
      cwd: '/home/me/project'
    })
    expect(readdirSync(sessionDir).sort()).toEqual(['checkpoint.json', 'meta.json'])
    expect(existsSync(blob)).toBe(false)
  })

  // #73147: history without its own cwd opens at the workspace root, not the raw workspace key.
  it.each([
    ['folder:f1', '/home/user/folder'],
    ['repo-1::/home/user/proj::workspace:00000000-0000-4000-8000-000000000001', '/home/user/proj']
  ])('installs cwd-less moved history for %s at its workspace root', async (worktreeId, cwd) => {
    const migration = importReceipt()
    const tabId = `tab-${randomUUID()}`
    const paneKey = makePaneKey(tabId, randomUUID())
    const blob = getOrcadMigrationReceivedBlobPath(root, migration, {
      blobKind: 'terminal-history',
      key: orcadMigrationTerminalHistoryKey(paneKey)
    })
    mkdirSync(dirname(blob), { recursive: true })
    writeFileSync(
      blob,
      JSON.stringify({ version: 1, paneKey, cwd: null, cols: 80, rows: 24, checkpoint })
    )
    const defaults = getDefaultPersistedState(root)
    const folder: FolderWorkspace = {
      id: 'f1',
      projectGroupId: 'group-1',
      name: 'Folder',
      folderPath: '/home/user/folder',
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      createdAt: 0,
      updatedAt: 0
    }
    const persistence = new OrcadMigrationBlobInstallPersistence({
      state: {
        ...defaults,
        orcadMigrationImportReceipts: [migration],
        folderWorkspaces: [folder],
        workspaceSession: {
          ...defaults.workspaceSession,
          tabsByWorktree: { [worktreeId]: [terminalTab(tabId, worktreeId)] }
        }
      },
      orcadMigrationBlobRoot: root,
      orcadTerminalRestoreHints: new OrcadTerminalRestoreHintStore(root),
      paneShellPath: () => '/bin/bash',
      deferredShellHistoryWorktreeIds: new Set<string>(),
      writeGeneration: 0,
      lastDurableWriteGeneration: 0,
      orcadMigrationCommitWriteGenerations: new Map<string, number>()
    })

    persistence.installPendingOrcadMigrationReceivedBlobs()
    await persistence.whenOrcadMigrationTerminalHistoryInstalled()

    const sessionDir = join(
      getDaemonHistoryDir(),
      getHistorySessionDirName(movedPaneHistorySessionId(worktreeId, paneKey))
    )
    expect(JSON.parse(readFileSync(join(sessionDir, 'checkpoint.json'), 'utf8'))).toEqual({
      ...checkpoint,
      cwd
    })
  })
})
