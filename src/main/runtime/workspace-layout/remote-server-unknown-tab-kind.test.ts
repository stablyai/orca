import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
  RemoteServerDesktopOverlayStore
} from './remote-server-desktop-overlay-store'
import {
  REMOTE_SERVER_LAST_SEEN_FILE_NAME,
  RemoteServerLastSeenStore
} from './remote-server-last-seen-store'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV_ID = 'env-future-kind'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_A = 'repo-r::/srv/ws-a'
const WS_B = 'repo-r::/srv/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'

function unknownTab(id: string, kind = 'future-kind'): PublishedWorkspaceLayout['tabs'][number] {
  return {
    id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating a newer server's unknown tab kind.
    kind: kind as PublishedWorkspaceLayout['tabs'][number]['kind'],
    entityId: `${id}-entity`,
    executionHostId: 'local',
    createdAt: 4,
    customTitle: 'Future Tab',
    color: null
  }
}

function makePublishedWorkspace(
  worktreeId: string,
  title = 'Remote Shell'
): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: 'g-1', tabIds: ['tab-term-1', 'tab-ed-1', 'tab-br-1'] }],
    tabs: [
      {
        id: 'tab-term-1',
        kind: 'terminal',
        entityId: 'tab-term-1',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: title,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [{ leafId: LEAF_1, terminalHandle: 'h-live-1' }]
        }
      },
      {
        id: 'tab-ed-1',
        kind: 'editor',
        entityId: '/srv/ws-a/README.md',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        editorView: {
          view: { mode: 'edit' },
          file: {
            filePath: '/srv/ws-a/README.md',
            relativePath: 'README.md',
            worktreeId,
            language: 'markdown'
          }
        }
      },
      {
        id: 'tab-br-1',
        kind: 'browser',
        entityId: 'br-1',
        executionHostId: 'local',
        createdAt: 3,
        customTitle: 'Docs',
        color: null
      }
    ],
    editorFiles: [
      { filePath: '/srv/ws-a/README.md', relativePath: 'README.md', language: 'markdown' }
    ],
    browserTabs: [{ id: 'br-1', label: 'Docs', pageIds: ['page-1'], createdAt: 100 }]
  }
}

describe('unknown server tab kinds (forward compatibility)', () => {
  const tempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-unknown-tab-kind-'))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1'))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves saved overlay and raw last-seen on disk across restart when downgrade handback is skipped as incomplete', async () => {
    const dir = makeTempDir()
    const baseWsA = makePublishedWorkspace(WS_A, 'Workspace A Shell')
    const futureTab = unknownTab('tab-future-a')
    const wsAWithUnknown: PublishedWorkspaceLayout = {
      ...baseWsA,
      groups: [{ id: 'g-1', tabIds: [futureTab.id, ...baseWsA.groups[0]!.tabIds] }],
      tabs: [futureTab, ...baseWsA.tabs]
    }
    const wsB: PublishedWorkspaceLayout = {
      worktreeId: WS_B,
      groups: [{ id: 'g-b', tabIds: ['tab-ed-b'] }],
      tabs: [
        {
          id: 'tab-ed-b',
          kind: 'editor',
          entityId: '/srv/ws-b/notes.md',
          executionHostId: 'local',
          createdAt: 2,
          customTitle: null,
          color: null,
          editorView: {
            view: { mode: 'edit' },
            file: {
              filePath: '/srv/ws-b/notes.md',
              relativePath: 'notes.md',
              worktreeId: WS_B,
              language: 'markdown'
            }
          }
        }
      ],
      editorFiles: [
        { filePath: '/srv/ws-b/notes.md', relativePath: 'notes.md', language: 'markdown' }
      ],
      browserTabs: []
    }

    const lastSeenWriter = new RemoteServerLastSeenStore(200)
    lastSeenWriter.initialize(dir)
    await lastSeenWriter.ready()
    lastSeenWriter.update(ENV_ID, { [WS_A]: wsAWithUnknown, [WS_B]: wsB })
    lastSeenWriter.dispose()

    const overlayWriter = new RemoteServerDesktopOverlayStore(200)
    overlayWriter.initialize(dir)
    await overlayWriter.ready()
    expect(
      overlayWriter.applyPatch(ENV_ID, MAIN_WINDOW_KEY, {
        draftsSet: {
          [pureClientDraftTabKey(WS_B, '/srv/ws-b/notes.md')]: {
            filePath: '/srv/ws-b/notes.md',
            relativePath: 'notes.md',
            worktreeId: WS_B,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'unsaved draft in workspace B must survive',
            lastKnownDiskSignature: 'sig-b'
          }
        }
      })
    ).toBe(true)
    overlayWriter.dispose()

    const rawLastSeenBefore = readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')
    const rawOverlayBefore = readFileSync(
      join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME),
      'utf8'
    )

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handBacks: WorkspaceSessionState[] = []
    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir, {
      onHandBackToStore: (_hostId, session) => handBacks.push(session)
    })
    await partitions.ready()

    // Downgrade (and repeated downgrade status events) skip incomplete handback without deleting disk files.
    partitions.onPureClientDowngraded(ENV_ID)
    partitions.onPureClientDowngraded(ENV_ID)
    expect(handBacks).toHaveLength(0)
    expect(partitions.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    partitions.dispose()

    expect(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')).toBe(
      rawLastSeenBefore
    )
    expect(
      Object.values(
        JSON.parse(readFileSync(join(dir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8'))
          .servers[ENV_ID].byWindow
      )
    ).toEqual(Object.values(JSON.parse(rawOverlayBefore).servers[ENV_ID].byWindow))

    // After restart, workspace B's unsaved draft and raw last-seen data survive intact.
    const restarted = new RemoteServerPureClientPartitions()
    restarted.initialize(dir)
    await restarted.ready()
    const restored = restarted.readLastSeenSession(HOST_ID)
    expect(restored?.openFilesByWorktree?.[WS_B]?.[0]).toMatchObject({
      filePath: '/srv/ws-b/notes.md',
      dirtyDraftContent: 'unsaved draft in workspace B must survive',
      lastKnownDiskSignature: 'sig-b',
      runtimeEnvironmentId: ENV_ID
    })
    expect(restored?.tabsByWorktree[WS_A]).toHaveLength(1)
    expect(warnSpy).toHaveBeenCalled()
    restarted.dispose()
  })
})
