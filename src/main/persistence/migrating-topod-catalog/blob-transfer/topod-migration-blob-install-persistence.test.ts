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
import { TOPOD_MIGRATION_MANIFEST_VERSION } from '../../../../shared/topod-migration/topod-migration-manifest-validation'
import type { TopodMigrationImportReceipt } from '../../../../shared/topod-migration/topod-migration-manifest'
import { getDefaultPersistedState } from '../../../../shared/topo-profiles/constants'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { directoryFsyncSupported } from '../../../filesystem/directory-fsync-support.test-support'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import { TOPO_E2E_WSL_MOVE_DESTINATION_ENV } from '../../../topod/migration/topod-migration-wsl-destination'
import { claimMovedPaneHistorySession } from '../../../runtime/session-lifecycle/projection/moved-pane-history-claim'
import {
  movedPaneHistorySessionId,
  topodMigrationTerminalHistoryKey
} from '../terminal-history/topod-terminal-history-installer'
import { TopodTerminalRestoreHintStore } from '../terminal-history/topod-terminal-restore-hint-store'
import { TopodMigrationBlobInstallPersistence } from './topod-migration-blob-install-persistence'
import { getTopodMigrationReceivedBlobPath } from './topod-migration-blob-staging'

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

describe('TopodMigrationBlobInstallPersistence terminal history', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'topo-moved-history-'))
    vi.stubEnv(TOPO_E2E_WSL_MOVE_DESTINATION_ENV, '1')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  // #53168: the history must be durable before its blob goes, and a first start must wait for it.
  it('makes the moved session durable before deleting its blob, and a first start claims it', async () => {
    const migration: TopodMigrationImportReceipt = {
      version: TOPOD_MIGRATION_MANIFEST_VERSION,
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
    const worktreeId = `repo::${join(root, 'workspace')}`
    const tabId = `tab-${randomUUID()}`
    const leafId = randomUUID()
    const paneKey = makePaneKey(tabId, leafId)
    const blob = getTopodMigrationReceivedBlobPath(root, migration, {
      blobKind: 'terminal-history',
      key: topodMigrationTerminalHistoryKey(paneKey)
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
    const tab: TerminalTab = {
      id: tabId,
      ptyId: null,
      worktreeId,
      title: 'Terminal 1',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
    const defaults = getDefaultPersistedState(root)
    const runtime: ConstructorParameters<typeof TopodMigrationBlobInstallPersistence>[0] = {
      state: {
        ...defaults,
        topodMigrationImportReceipts: [migration],
        workspaceSession: { ...defaults.workspaceSession, tabsByWorktree: { [worktreeId]: [tab] } }
      },
      topodMigrationBlobRoot: root,
      topodTerminalRestoreHints: new TopodTerminalRestoreHintStore(root),
      paneShellPath: () => '/bin/bash',
      deferredShellHistoryWorktreeIds: new Set<string>(),
      writeGeneration: 0,
      lastDurableWriteGeneration: 0,
      topodMigrationCommitWriteGenerations: new Map<string, number>()
    }
    const persistence = new TopodMigrationBlobInstallPersistence(runtime)
    const historyRoot = getDaemonHistoryDir()
    const directoryFsync = directoryFsyncSupported(historyRoot)
    syscalls.length = 0

    persistence.installPendingTopodMigrationReceivedBlobs()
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
})
