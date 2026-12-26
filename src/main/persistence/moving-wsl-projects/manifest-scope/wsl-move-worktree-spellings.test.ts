import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  makeWorktreeLineage,
  testState
} from '../../persistence-test-harness'
import {
  tabGroup,
  terminalTab,
  unifiedTab
} from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  exportWslMoveManifest,
  type WslMoveManifestExportRequest
} from './wsl-move-manifest-export'

// Git for Windows named the folder of a mapped drive `//…`; Git in the distro lists it `\\…`.
const saved = 'app:://wsl.localhost/Ubuntu/home/u/app'
const listed = 'app::\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
const mapped = 'app::Q:\\home\\u\\app'
const moved = 'app::/home/u/app'
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
const chatTab = (id: string, worktreeId: string, groupId: string): Tab => ({
  ...unifiedTab(id, worktreeId, groupId),
  contentType: 'agent-session',
  entityId: id.replace('structured-agent-session-', '').replace(':history-1', '')
})

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-move-spellings-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function profile(session: Partial<WorkspaceSessionState>, repoPath = saved.slice('app::'.length)) {
  const store = createStore()
  store.addRepo(makeRepo({ id: 'app', path: repoPath }))
  store.parts.sessionSnapshots.setWorkspaceSession({ ...getDefaultWorkspaceSession(), ...session })
  return store
}

function exported(
  store: ReturnType<typeof createStore>,
  drives: Pick<WslMoveManifestExportRequest, 'driveFolders' | 'unmovedPaths'> = {}
) {
  const result = exportWslMoveManifest(store, {
    migrationId: 'm1',
    now: () => new Date(0),
    distro: 'Ubuntu',
    destinationEnvironmentId: 'wsl:Ubuntu',
    generation: 1,
    repoIds: ['app'],
    folderWorkspaceIds: [],
    mappedDrives: [{ letter: 'Q', share: '\\\\wsl.localhost\\Ubuntu' }],
    ...drives
  })
  return { ...result, dormant: result.manifest.payload.dormantState! }
}

describe('exporting a project saved under two spellings of its folder', () => {
  it('counts a chat listed under both once, and moves the terminals of either', () => {
    // The window's name for a chat tab whose usual id is taken.
    const secondTab = 'structured-agent-session-chat-1:history-1'
    const store = profile({
      tabsByWorktree: {
        [listed]: [terminalTab('tab-1', listed, null, null)],
        [saved]: [terminalTab('tab-2', saved, null, null)]
      },
      unifiedTabs: {
        [listed]: [
          unifiedTab('tab-1', listed, 'g1'),
          chatTab('structured-agent-session-chat-1', listed, 'g1')
        ],
        [saved]: [
          chatTab(secondTab, saved, 'g2'),
          chatTab('structured-agent-session-chat-2', saved, 'g2'),
          unifiedTab('tab-2', saved, 'g2')
        ]
      },
      tabGroups: {
        [listed]: [tabGroup('g1', listed, ['tab-1', 'structured-agent-session-chat-1'])],
        [saved]: [tabGroup('g2', saved, [secondTab, 'structured-agent-session-chat-2', 'tab-2'])]
      },
      tabGroupLayouts: {
        [listed]: { type: 'leaf', groupId: 'g1' },
        [saved]: { type: 'leaf', groupId: 'g2' }
      },
      activeTabIdByWorktree: { [listed]: 'tab-1', [saved]: 'tab-2' }
    })
    const before = JSON.stringify(store.getWorkspaceSession())

    const { dormant, blockers, workspaceIds, chatCount } = exported(store)

    expect(blockers).toEqual([])
    expect(chatCount).toBe(2)
    const session = dormant.workspaceSession!
    expect(Object.keys(session.tabsByWorktree)).toEqual([moved])
    expect(session.tabsByWorktree[moved].map((tab) => tab.id)).toEqual(['tab-1', 'tab-2'])
    expect(session.tabGroups?.[moved]).toEqual([
      {
        id: 'g1',
        worktreeId: moved,
        activeTabId: 'tab-1',
        tabOrder: ['tab-1', 'tab-2']
      }
    ])
    expect(session.unifiedTabs?.[moved].map((tab) => [tab.id, tab.groupId])).toEqual([
      ['tab-1', 'g1'],
      ['tab-2', 'g1']
    ])
    // Sleep and shell history still ask for both: a terminal can run under either.
    expect(workspaceIds).toEqual(expect.arrayContaining([listed, saved]))
    // A preview writes nothing.
    expect(JSON.stringify(store.getWorkspaceSession())).toBe(before)
  })

  it('names a mapped drive that only a file of one spelling is on', () => {
    const store = profile({
      tabsByWorktree: { [listed]: [terminalTab('tab-1', listed, null, null)] },
      openFilesByWorktree: {
        [saved]: [
          {
            filePath: 'Q:\\home\\u\\app\\a.md',
            relativePath: 'a.md',
            worktreeId: saved,
            language: 'markdown'
          }
        ]
      }
    })

    expect(exported(store).mappedDriveLetters).toEqual(['Q'])
  })

  it('keeps one tab for a file open under both, and every tab of a group both hold', () => {
    const file = (worktreeId: string, filePath: string) => ({
      filePath,
      relativePath: 'a.md',
      worktreeId,
      language: 'markdown'
    })
    const slashPath = '//wsl.localhost/Ubuntu/home/u/app/a.md'
    const otherPath = '//wsl.localhost/Ubuntu/home/u/app/b.md'
    const sharePath = '\\\\wsl.localhost\\Ubuntu\\home\\u\\app\\a.md'
    const store = profile({
      openFilesByWorktree: {
        [listed]: [file(listed, sharePath)],
        [saved]: [file(saved, slashPath), file(saved, otherPath)]
      },
      unifiedTabs: {
        [listed]: [unifiedTab(sharePath, listed, 'g1')],
        [saved]: [unifiedTab(slashPath, saved, 'g1'), unifiedTab(otherPath, saved, 'g1')]
      },
      tabGroups: {
        [listed]: [tabGroup('g1', listed, [sharePath])],
        [saved]: [tabGroup('g1', saved, [slashPath, otherPath])]
      },
      markdownFrontmatterVisible: { [slashPath]: false }
    })

    const session = exported(store).dormant.workspaceSession!

    const files = ['/home/u/app/a.md', '/home/u/app/b.md']
    expect(session.openFilesByWorktree?.[moved].map((row) => row.filePath)).toEqual(files)
    expect(session.unifiedTabs?.[moved].map((tab) => tab.id)).toEqual(files)
    expect(session.tabGroups?.[moved].map((group) => group.tabOrder)).toEqual([files])
    expect(session.markdownFrontmatterVisible).toEqual({ '/home/u/app/a.md': false })
  })

  it('keeps the details saved under each spelling, a mapped drive included', () => {
    const store = profile({})
    store.setWorktreeMeta(local(mapped), { displayName: 'my app', lastActivityAt: 5 })
    store.setWorktreeMeta(local(saved), { comment: 'read me first', lastActivityAt: 9 })
    store.setWorktreeMeta(local(listed), { lastActivityAt: 20 })

    const { dormant } = exported(store)

    expect(dormant.worktreeMeta).toHaveLength(1)
    expect(dormant.worktreeMeta[0]).toMatchObject({
      worktreeId: moved,
      meta: { displayName: 'my app', comment: 'read me first', lastActivityAt: 20 }
    })
  })
  it('lists a tab only in the group it is shown in', () => {
    const store = profile({
      unifiedTabs: {
        [listed]: [unifiedTab('tab-1', listed, 'g1'), unifiedTab('tab-2', listed, 'g2')],
        [saved]: [unifiedTab('tab-2', saved, 'g1'), unifiedTab('tab-3', saved, 'g1')]
      },
      tabsByWorktree: {
        [listed]: ['tab-1', 'tab-2'].map((id) => terminalTab(id, listed, null, null)),
        [saved]: ['tab-2', 'tab-3'].map((id) => terminalTab(id, saved, null, null))
      },
      tabGroups: {
        [listed]: [tabGroup('g1', listed, ['tab-1']), tabGroup('g2', listed, ['tab-2'])],
        [saved]: [tabGroup('g1', saved, ['tab-2', 'tab-3'])]
      },
      tabGroupLayouts: {
        [listed]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'g1' },
          second: { type: 'leaf', groupId: 'g2' }
        },
        [saved]: { type: 'leaf', groupId: 'g1' }
      },
      activeTabIdByWorktree: { [listed]: 'tab-1', [saved]: 'tab-3' }
    })

    const groups = exported(store).dormant.workspaceSession!.tabGroups?.[moved]

    expect(groups?.map((group) => [group.id, group.tabOrder])).toEqual([
      ['g1', ['tab-1', 'tab-3']],
      ['g2', ['tab-2']]
    ])
  })

  it('keeps a parent and child linked when their folders fold into one spelling', () => {
    const child = (id: string) => `${id}-child`
    const store = profile({})
    const instance = (id: string, lastActivityAt: number) =>
      store.setWorktreeMeta(local(id), { comment: id, lastActivityAt }).instanceId!
    // The old spelling holds the newer work, the listed one the instance that is kept.
    const [parentKept, childKept] = [instance(listed, 1), instance(child(listed), 1)]
    const [parentOld, childOld] = [instance(saved, 9), instance(child(saved), 9)]
    store.setWorktreeLineage(
      local(child(saved)),
      makeWorktreeLineage({
        worktreeId: child(saved),
        worktreeInstanceId: childOld,
        parentWorktreeId: saved,
        parentWorktreeInstanceId: parentOld
      })
    )

    const { dormant, blockers } = exported(store)

    expect(blockers).toEqual([])
    const instances = new Map(dormant.worktreeMeta.map((row) => [row.worktreeId, row.meta]))
    expect(instances.get(moved)?.instanceId).toBe(parentKept)
    expect(instances.get(child(moved))?.instanceId).toBe(childKept)
    expect(dormant.worktreeLineage[0].lineage).toMatchObject({
      worktreeInstanceId: childKept,
      parentWorktreeInstanceId: parentKept
    })
  })

  it('keeps the parent the listed spelling shows when each names another one', () => {
    const store = profile({})
    const [childId, first, second] = ['child', 'first', 'second'].map((name) => `${listed}-${name}`)
    const oldChild = `${saved}-child`
    for (const [id, parent] of [
      [oldChild, first],
      [childId, second]
    ]) {
      store.setWorktreeLineage(
        local(id),
        makeWorktreeLineage({
          worktreeId: id,
          worktreeInstanceId: store.setWorktreeMeta(local(id), {}).instanceId!,
          parentWorktreeId: parent,
          parentWorktreeInstanceId: store.setWorktreeMeta(local(parent), {}).instanceId!
        })
      )
    }

    const { dormant, blockers } = exported(store)

    expect(blockers).toEqual([])
    expect(
      dormant.worktreeLineage.map((row) => [row.worktreeId, row.lineage.parentWorktreeId])
    ).toEqual([[`${moved}-child`, `${moved}-second`]])
  })

  it('leaves the share spellings of a Windows-drive workspace out of the one that moves', () => {
    const drive = 'C:\\trees\\wt'
    const unmoved = ['//wsl.localhost/Ubuntu/mnt/c/trees/wt', '\\\\wsl$\\Ubuntu\\mnt\\c\\trees\\wt']
    const store = profile({
      tabsByWorktree: Object.fromEntries(
        [drive, ...unmoved].map((path, index) => {
          const id = `app::${path}`
          return [id, [terminalTab(`tab-${index}`, id, null, null)]]
        })
      )
    })

    const { dormant, worktrees } = exported(store, {
      driveFolders: [{ letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\mnt\\c', folder: drive }],
      unmovedPaths: unmoved
    })

    const tabs = dormant.workspaceSession!.tabsByWorktree
    expect(Object.entries(tabs).map(([id, rows]) => [id, rows.map((tab) => tab.id)])).toEqual([
      ['app::/mnt/c/trees/wt', ['tab-0']]
    ])
    expect(worktrees.map((row) => row.sourceWorktreeId)).toEqual([
      'app:://wsl.localhost/Ubuntu/home/u/app',
      `app::${drive}`,
      listed
    ])
  })
})
