import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { OrcadMigrationManifest } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  makeWorktreeLineage,
  testState,
  writeDataFile
} from '../../persistence-test-harness'
import {
  tabGroup,
  terminalTab,
  unifiedTab
} from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { wslMoveDesktopRewriteContext } from '../desktop-state/wsl-move-rewrite-step'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { applyWslMoveHostSessionSeed } from '../desktop-state/wsl-move-main-rewrite-stores'
import { wslMoveRewriteScope } from '../desktop-state/wsl-move-rewrite-scope'
import { journalWslMove, planWslMove } from './wsl-move-delta-plan'
import { exportWslMoveManifest } from './wsl-move-manifest-export'

const saved = 'app:://wsl.localhost/Ubuntu/home/u/app'
const listed = 'app::\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
const moved = 'app::/home/u/app'
const child = `${saved}-child`

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-move-identities-'))
})
afterEach(async () => {
  resetWslMoveDesktopRewriteStoresForTests()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function exported(store: ReturnType<typeof createStore>) {
  const result = exportWslMoveManifest(store, {
    migrationId: 'm1',
    now: () => new Date(0),
    distro: 'Ubuntu',
    destinationEnvironmentId: 'wsl:Ubuntu',
    generation: 1,
    repoIds: ['app'],
    folderWorkspaceIds: []
  })
  return { ...result, dormant: result.manifest.payload.dormantState! }
}

/** What this computer opens the moved project from: drafts never enter the manifest. */
function seededSession(store: ReturnType<typeof createStore>, manifest: OrcadMigrationManifest) {
  const planned = planWslMove(
    testState.dir,
    { repos: store.getRepos(), folderWorkspaces: [], projectGroups: [] },
    'Ubuntu',
    { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] }
  )
  if (planned.outcome !== 'ready') {
    throw new Error(planned.code)
  }
  journalWslMove({
    userDataPath: testState.dir,
    plan: planned.plan,
    manifest,
    destinationName: 'Ubuntu'
  })
  const [cutover] = listWslMoveCutovers(testState.dir)
  let seeded = getDefaultWorkspaceSession()
  applyWslMoveHostSessionSeed(
    {
      getWorkspaceSession: (hostId) => (hostId === 'local' ? store.getWorkspaceSession() : seeded),
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next) => {
            seeded = next
          }
        }
      }
    },
    cutover,
    wslMoveRewriteScope(wslMoveDesktopRewriteContext(testState.dir, cutover)),
    new Set()
  )
  return seeded
}

describe('exporting a folder with several saved sets of details', () => {
  function savedTwice(
    aliases: Record<string, string[]>,
    session?: WorkspaceSessionState,
    mid = {}
  ) {
    const full = createStore().setWorktreeMeta(hostWorktreeTarget({ id: child, hostId: 'local' }), {
      comment: 'child'
    })
    const row = (instanceId: string, meta: object) => ({
      ...full,
      comment: '',
      instanceId,
      ...meta
    })
    const newest = row('new', { displayName: 'new name', lastActivityAt: 9 })
    writeDataFile({
      repos: [makeRepo({ id: 'app', path: saved.slice('app::'.length) })],
      worktreeMeta: { [child]: full, ...(aliases[listed] ? { [listed]: newest } : {}) },
      worktreeMetaByIdentity: {
        'wt2:local:old': row('old', {
          displayName: 'old name',
          comment: 'only here',
          lastActivityAt: 5
        }),
        'wt2:local:mid': row('mid', { isPinned: true, lastActivityAt: 7, ...mid }),
        'wt2:local:new': newest
      },
      worktreeIdentityAliases: Object.fromEntries(
        Object.entries(aliases).map(([id, keys]) => [
          composeWorktreeHostIdentity('local', id),
          keys
        ])
      ),
      worktreeLineageById: {
        [child]: makeWorktreeLineage({
          worktreeId: child,
          worktreeInstanceId: full.instanceId!,
          parentWorktreeId: saved,
          parentWorktreeInstanceId: 'old'
        })
      },
      ...(session ? { workspaceSession: session } : {})
    })
    return createStore()
  }

  it('moves one set, newest first, with its tabs, chats, drafts and children', () => {
    const store = savedTwice(
      { [saved]: ['wt2:local:old', 'wt2:local:new'] },
      {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: { [saved]: [terminalTab('tab-1', saved, null, null)] },
        unifiedTabs: {
          [saved]: [
            unifiedTab('tab-1', saved, 'g1'),
            {
              ...unifiedTab('structured-agent-session-chat-1', saved, 'g1'),
              contentType: 'agent-session',
              entityId: 'chat-1'
            }
          ]
        },
        tabGroups: {
          [saved]: [tabGroup('g1', saved, ['tab-1', 'structured-agent-session-chat-1'])]
        },
        openFilesByWorktree: {
          [saved]: [
            {
              filePath: '//wsl.localhost/Ubuntu/home/u/app/a.md',
              relativePath: 'a.md',
              worktreeId: saved,
              language: 'markdown',
              dirtyDraftContent: 'unsaved'
            }
          ]
        }
      }
    )

    const { dormant, blockers, chatCount, manifest } = exported(store)

    expect(blockers).toEqual([])
    expect(dormant.worktreeMeta.find((row) => row.worktreeId === moved)?.meta).toMatchObject({
      instanceId: 'new',
      displayName: 'new name',
      comment: 'only here'
    })
    expect(dormant.worktreeLineage[0].lineage.parentWorktreeInstanceId).toBe('new')
    const session = dormant.workspaceSession!
    expect(session.tabsByWorktree[moved].map((tab) => tab.id)).toEqual(['tab-1'])
    expect(session.openFilesByWorktree?.[moved].map((file) => file.filePath)).toEqual([
      '/home/u/app/a.md'
    ])
    expect(seededSession(store, manifest).openFilesByWorktree?.[moved][0].dirtyDraftContent).toBe(
      'unsaved'
    )
    expect(chatCount).toBe(1)
  })

  it('keeps what only one set holds when two spellings share another', () => {
    const store = savedTwice({
      [saved]: ['wt2:local:old', 'wt2:local:new'],
      [listed]: ['wt2:local:new', 'wt2:local:mid']
    })

    const { dormant, blockers } = exported(store)

    expect(blockers).toEqual([])
    expect(dormant.worktreeMeta.find((row) => row.worktreeId === moved)?.meta).toMatchObject({
      instanceId: 'new',
      displayName: 'new name',
      comment: 'only here',
      isPinned: true
    })
  })

  it('takes a detail two of those sets hold from the newer one', () => {
    const store = savedTwice(
      {
        [saved]: ['wt2:local:old', 'wt2:local:new'],
        [listed]: ['wt2:local:new', 'wt2:local:mid']
      },
      undefined,
      { comment: 'newer' }
    )

    const { dormant } = exported(store)

    expect(dormant.worktreeMeta.find((row) => row.worktreeId === moved)?.meta.comment).toBe('newer')
  })

  it("refuses when one of the sets is also another folder's", () => {
    const store = savedTwice({
      [saved]: ['wt2:local:old', 'wt2:local:new'],
      [`${saved}-other`]: ['wt2:local:old']
    })

    expect(exported(store).blockers).toEqual([
      "1 saved workspace details can't move with this project yet."
    ])
  })

  it('refuses a folder whose own rows disagree, though folding its spellings would hide it', () => {
    const full = createStore().setWorktreeMeta(
      hostWorktreeTarget({ id: child, hostId: 'local' }),
      {}
    )
    const row = (instanceId: string, comment: string) => ({ ...full, instanceId, comment })
    writeDataFile({
      repos: [makeRepo({ id: 'app', path: saved.slice('app::'.length) })],
      worktreeMeta: { [saved]: row('old', 'one'), [listed]: row('new', 'shown') },
      worktreeMetaByIdentity: {
        'wt2:local:old': row('old', 'another'),
        'wt2:local:new': row('new', 'shown')
      },
      worktreeIdentityAliases: {
        [composeWorktreeHostIdentity('local', saved)]: ['wt2:local:old'],
        [composeWorktreeHostIdentity('local', listed)]: ['wt2:local:new']
      }
    })

    expect(exported(createStore()).blockers).toEqual([
      "1 saved workspace details can't move with this project yet."
    ])
  })
})

describe('unsaved texts of one file under two spellings of its folder', () => {
  const file = (worktreeId: string, text: string) => ({
    filePath: `${worktreeId.slice('app::'.length)}${worktreeId === listed ? '\\' : '/'}a.ts`,
    relativePath: 'a.ts',
    worktreeId,
    language: 'typescript',
    dirtyDraftContent: text
  })

  it.each([
    ['listed spelling saved first', [listed, saved]],
    ['listed spelling saved last', [saved, listed]]
  ])('shows the listed one on the host and keeps the other, %s', (_order, owners) => {
    const files: Record<string, ReturnType<typeof file>[]> = {
      [listed]: [file(listed, 'on screen')],
      [saved]: [file(saved, 'older')]
    }
    writeDataFile({
      repos: [makeRepo({ id: 'app', path: saved.slice('app::'.length) })],
      workspaceSession: {
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: listed,
        openFilesByWorktree: Object.fromEntries(owners.map((id) => [id, files[id]])),
        activeFileIdByWorktree: Object.fromEntries(owners.map((id) => [id, files[id][0].filePath]))
      }
    })
    const store = createStore()

    const { manifest, blockers } = exported(store)
    const moving = seededSession(store, manifest).openFilesByWorktree?.[moved]

    expect(blockers).toEqual([])
    expect(moving).toHaveLength(1)
    expect(moving?.[0]).toMatchObject({
      filePath: '/home/u/app/a.ts',
      dirtyDraftContent: 'on screen',
      strandedDrafts: [{ dirtyDraftContent: 'older' }]
    })
  })
})
