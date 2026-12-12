// Empty split group contracts across multi-chooser splits, shared visibility on every screen, anchor moves,
// window reloads, workspace sleep/wake, workspace deletion, and downgrade persistence.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  asLoaded,
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { removeWorkspaces } from '../../../../shared/workspace-layout/commands/workspace-layout-owner-transitions'
import { checkWorkspaceLayoutModelRules } from '../../../../shared/workspace-layout/invariants/workspace-layout-model-rules'
import { projectSessionTabs } from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import {
  loadWorkspaceLayout,
  loadWorkspaceLayoutWithoutReport
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { publishWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { paneKeyOf } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  heldLayoutLoadContext,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import { WorkspaceLayoutProjection } from '../../../runtime/terminal/surface/workspace-layout-projection'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  FIXTURE_GIT_WORKTREE_ID,
  openTopologyStore,
  reopenTopologyStore
} from '../testing/terminal-topology-profile-fixture'
import { applyCommandToSession } from './terminal-pane-admission'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const leafId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

const tempDirs: string[] = []

afterEach(async () => {
  await closeTrackedTopologyStores()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempProfileDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-empty-groups-'))
  tempDirs.push(dir)
  return dir
}

function load(session: WorkspaceSessionState, held?: PartitionHeldLayout) {
  return loadWorkspaceLayoutWithoutReport(LOCAL_EXECUTION_HOST_ID, session, {
    ...nameBasedLoadContext(),
    ...(held ? heldLayoutLoadContext(held) : {})
  })
}

function sessionWithTerminals(count: number): {
  session: WorkspaceSessionState
  groupId: string
  tabIds: string[]
} {
  const tabIds = Array.from({ length: count }, (_, index) => `tab-${index}`)
  const commands: LayoutCommand[] = tabIds.map((tabId, index) => ({
    type: 'createTerminalTab',
    workspace: WS,
    tabId,
    leafId: leafId(index + 1)
  }))
  const { model } = build(testContext(), commands)
  return {
    session: saveWorkspaceLayout(asLoaded(model)),
    groupId: model.workspaces[WS]!.groups[0]!.id,
    tabIds
  }
}

/** The groups main's frames draw: every window and paired desktop draws the same ones. */
function framedGroups(
  session: WorkspaceSessionState,
  held: PartitionHeldLayout | undefined
): string[] {
  const workspace = load(session, held).layout.workspaces[WS]
  if (!workspace) {
    return []
  }
  return publishWorkspaceLayout(workspace, LOCAL_EXECUTION_HOST_ID).groups.map((group) => group.id)
}

describe('splitting a chooser again and closing the source tab', () => {
  it('keeps both choosers when the source group closes after a chooser was split again', () => {
    const { session, groupId } = sessionWithTerminals(1)
    const first = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      {}
    )
    expect(first.value.ok).toBe(true)

    const second = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      first.session ?? session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-2',
        split: { besideGroupId: 'empty-1', direction: 'right' }
      },
      first.views
    )
    expect(second.value.ok).toBe(true)

    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      second.session ?? session,
      { type: 'closeTabs', workspace: WS, tabIds: ['tab-0'] },
      second.views
    )
    expect(closed.value.ok).toBe(true)

    const loaded = load(closed.session ?? session, closed.views).layout
    expect(checkWorkspaceLayoutModelRules([loaded])).toEqual([])
    expect(loaded.workspaces[WS]?.groups.map((group) => group.id)).toEqual(['empty-1', 'empty-2'])
  })

  it('keeps both choosers when splitting a lone chooser again', () => {
    const { model } = build(testContext(), [
      {
        type: 'openAgentSessionTab',
        workspace: WS,
        tabId: 'chat-1',
        sessionId: 's1',
        agent: 'claude'
      }
    ])
    const session = saveWorkspaceLayout(asLoaded(model))
    const sourceGroup = model.workspaces[WS]!.groups[0]!.id

    const first = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: sourceGroup, direction: 'right' }
      },
      {}
    )
    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      first.session ?? session,
      { type: 'closeTabs', workspace: WS, tabIds: ['chat-1'] },
      first.views
    )
    expect(closed.value.ok).toBe(true)
    const afterClose = closed.session!

    const splitAgain = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterClose,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-2',
        split: { besideGroupId: 'empty-1', direction: 'right' }
      },
      closed.views
    )
    expect(splitAgain.value.ok).toBe(true)

    const loaded = load(splitAgain.session ?? afterClose, splitAgain.views).layout
    expect(checkWorkspaceLayoutModelRules([loaded])).toEqual([])
    expect(loaded.workspaces[WS]?.groups.map((group) => group.id)).toEqual(['empty-1', 'empty-2'])
  })
})

describe('every window draws the chooser; phones list it once it has a tab', () => {
  it('frames carry the chooser for every window, and phones list it once its first tab lands', () => {
    const { session, groupId } = sessionWithTerminals(1)
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      {}
    )
    expect(created.value.ok).toBe(true)
    const afterCreate = created.session ?? session

    expect(framedGroups(afterCreate, created.views)).toEqual([groupId, 'empty-1'])

    const loadedBefore = load(afterCreate, created.views)
    const phoneBefore = projectSessionTabs(
      WS,
      loadedBefore.layout.workspaces[WS]!,
      { ...loadedBefore.desktopView, activeGroupIdByWorktree: { [WS]: 'empty-1' } },
      loadedBefore.facts,
      false
    )
    expect(phoneBefore.tabGroups?.map((group) => group.id)).toEqual([groupId])
    expect(phoneBefore.activeGroupId).toBe(groupId)

    // First tab lands in the chooser: phones now list the group too.
    const opened = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterCreate,
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'ed-1',
        fileId: '/workspace/README.md',
        contentType: 'editor',
        groupId: 'empty-1',
        file: { filePath: '/workspace/README.md', relativePath: 'README.md', language: 'markdown' }
      },
      created.views
    )
    expect(opened.value.ok).toBe(true)
    const afterOpen = opened.session!

    expect(framedGroups(afterOpen, opened.views)).toEqual([groupId, 'empty-1'])

    const loadedAfter = load(afterOpen, opened.views)
    const phoneAfter = projectSessionTabs(
      WS,
      loadedAfter.layout.workspaces[WS]!,
      loadedAfter.desktopView,
      loadedAfter.facts,
      false
    )
    expect(phoneAfter.tabGroups?.map((group) => group.id)).toEqual([groupId, 'empty-1'])
  })

  it('keeps a held chooser through another window moving an unrelated tab', () => {
    const { session, groupId } = sessionWithTerminals(3)
    const splitG2 = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: 'tab-2',
        besideGroupId: groupId,
        direction: 'down'
      },
      {}
    )
    expect(splitG2.value.ok).toBe(true)
    const group2 = splitG2.value.ok ? splitG2.value.result.groupId! : ''
    const afterG2 = splitG2.session!

    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterG2,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      splitG2.views
    )
    expect(created.value.ok).toBe(true)

    const moved = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? afterG2,
      { type: 'moveTab', workspace: WS, tabId: 'tab-1', toGroupId: group2, index: 0 },
      created.views
    )
    expect(moved.value.ok).toBe(true)

    expect(framedGroups(moved.session!, moved.views)).toEqual([groupId, group2, 'empty-1'])
  })

  it('keeps a held chooser through another window splitting another tab', () => {
    const { session, groupId } = sessionWithTerminals(2)
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      {}
    )
    expect(created.value.ok).toBe(true)

    const splitOther = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? session,
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: 'tab-1',
        besideGroupId: groupId,
        direction: 'down'
      },
      created.views
    )
    expect(splitOther.value.ok).toBe(true)
    const group2 = splitOther.value.ok ? splitOther.value.result.groupId! : ''

    expect(framedGroups(splitOther.session!, splitOther.views).toSorted()).toEqual(
      [groupId, group2, 'empty-1'].toSorted()
    )
  })
})

describe('another client closing, moving, or resizing around the anchor group', () => {
  it('keeps the chooser beside what is left, with a valid tree, when another client empties its anchor group', () => {
    const { session, groupId } = sessionWithTerminals(2)
    const splitG2 = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: 'tab-1',
        besideGroupId: groupId,
        direction: 'down'
      },
      {}
    )
    expect(splitG2.value.ok).toBe(true)
    const group2 = splitG2.value.ok ? splitG2.value.result.groupId! : ''
    const afterG2 = splitG2.session!

    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterG2,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      splitG2.views
    )
    expect(created.value.ok).toBe(true)

    // Client B moves G1's sole tab into G2, closing G1.
    const moved = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? afterG2,
      { type: 'moveTab', workspace: WS, tabId: 'tab-0', toGroupId: group2, index: 0 },
      created.views
    )
    expect(moved.value.ok).toBe(true)
    expect(checkWorkspaceLayoutModelRules([load(moved.session!, moved.views).layout])).toEqual([])
    expect(framedGroups(moved.session!, moved.views)).toEqual([group2, 'empty-1'])
  })

  it('keeps the tree valid and the chooser when another client moves its anchor group', () => {
    const { session, groupId } = sessionWithTerminals(2)
    const splitG2 = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: 'tab-1',
        besideGroupId: groupId,
        direction: 'down'
      },
      {}
    )
    const group2 = splitG2.value.ok ? splitG2.value.result.groupId! : ''
    const afterG2 = splitG2.session!

    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterG2,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      splitG2.views
    )

    // Client B moves G1 (sole tab) to the right of G2 via splitGroup.
    const movedGroup = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? afterG2,
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: 'tab-0',
        besideGroupId: group2,
        direction: 'right'
      },
      created.views
    )
    expect(movedGroup.value.ok).toBe(true)
    expect(
      checkWorkspaceLayoutModelRules([load(movedGroup.session!, movedGroup.views).layout])
    ).toEqual([])
    expect(framedGroups(movedGroup.session!, movedGroup.views)).toContain('empty-1')
  })

  it('takes another client dragging the divider of a tree that holds the chooser', () => {
    const { session, groupId } = sessionWithTerminals(2)
    const splitG2 = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'splitGroup',
        workspace: WS,
        tabId: 'tab-1',
        besideGroupId: groupId,
        direction: 'right'
      },
      {}
    )
    const group2 = splitG2.value.ok ? splitG2.value.result.groupId! : ''
    const afterG2 = splitG2.session!

    // Client A splits a chooser to the LEFT of G1: main holds split(split(empty-1, G1), G2).
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterG2,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'left' }
      },
      splitG2.views
    )
    expect(created.value.ok).toBe(true)

    // Client B draws the same tree and drags its root divider.
    const resized = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? afterG2,
      {
        type: 'setGroupRatios',
        workspace: WS,
        ratios: [
          {
            path: '',
            ratio: 0.3,
            split: { direction: 'horizontal', first: 'empty-1', second: group2 }
          }
        ]
      },
      created.views
    )
    expect(resized.value).toEqual({ ok: true, result: {} })
    const tree = load(resized.session!, resized.views).layout.workspaces[WS]!.groupLayout
    expect(tree).toMatchObject({ type: 'split', ratio: 0.3 })
    expect(framedGroups(resized.session!, resized.views)).toContain('empty-1')
  })
})

describe('a reloaded or second window opening into a workspace whose only pane is a chooser', () => {
  function workspaceWithLoneChooser() {
    const { model } = build(testContext(), [
      {
        type: 'openAgentSessionTab',
        workspace: WS,
        tabId: 'chat-1',
        sessionId: 's1',
        agent: 'claude'
      }
    ])
    const session = saveWorkspaceLayout(asLoaded(model))
    const sourceGroup = model.workspaces[WS]!.groups[0]!.id
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-a',
        split: { besideGroupId: sourceGroup, direction: 'right' }
      },
      {}
    )
    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? session,
      { type: 'closeTabs', workspace: WS, tabIds: ['chat-1'] },
      created.views
    )
    expect(closed.value.ok).toBe(true)
    return { session: closed.session!, views: closed.views }
  }

  it('lets a reloaded or second window open an editor file into the chooser it draws', () => {
    const { session, views } = workspaceWithLoneChooser()
    // The other window draws the chooser as the workspace's only pane and opens a file into it.
    expect(framedGroups(session, views)).toEqual(['empty-a'])

    const opened = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'ed-b',
        fileId: '/workspace/README.md',
        contentType: 'editor',
        groupId: 'empty-a',
        file: { filePath: '/workspace/README.md', relativePath: 'README.md', language: 'markdown' }
      },
      views
    )
    expect(opened.value.ok).toBe(true)
    expect(framedGroups(opened.session!, opened.views)).toEqual(['empty-a'])
    expect(opened.views?.[WS]?.emptyGroups).toBeUndefined()
  })

  it('lands a file opened before the window drew main’s frame in the chooser, not refused', () => {
    const { session, views } = workspaceWithLoneChooser()
    // A reloaded window that has not drawn the workspace yet sends its own root group.
    const opened = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'ed-early',
        fileId: '/workspace/README.md',
        contentType: 'editor',
        groupId: 'window-root',
        file: { filePath: '/workspace/README.md', relativePath: 'README.md', language: 'markdown' }
      },
      views
    )
    expect(opened.value.ok).toBe(true)
    expect(framedGroups(opened.session!, opened.views)).toEqual(['empty-a'])
  })

  it('places a reloaded or second window terminal tab in the chooser it draws', () => {
    const { session, views } = workspaceWithLoneChooser()
    expect(framedGroups(session, views)).toEqual(['empty-a'])

    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createTerminalTab',
        workspace: WS,
        tabId: 'term-b',
        leafId: leafId(9),
        groupId: 'empty-a'
      },
      views
    )
    expect(created.value.ok).toBe(true)
    expect(framedGroups(created.session!, created.views)).toEqual(['empty-a'])
  })
})

describe('workspace sleep/wake and workspace delete with a chooser held', () => {
  it('keeps a held chooser through workspace sleep and wake without saving it to disk', () => {
    const { session, groupId } = sessionWithTerminals(1)
    const paneKey = paneKeyOf('tab-0', leafId(1))
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      {}
    )
    expect(created.value.ok).toBe(true)
    const afterCreate = created.session ?? session

    const slept = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterCreate,
      {
        type: 'sleep',
        workspace: WS,
        paneKeys: [paneKey],
        records: [
          {
            paneKey,
            tabId: 'tab-0',
            worktreeId: WS,
            agent: 'claude',
            providerSession: { key: 'session_id', id: 'agent-session-1', cwd: '/workspace' },
            prompt: 'hello',
            state: 'waiting',
            capturedAt: 100,
            updatedAt: 100,
            origin: 'worktree-sleep'
          }
        ]
      },
      created.views
    )
    expect(slept.value.ok).toBe(true)
    const afterSleep = slept.session!
    expect(
      Object.values(afterSleep.tabGroups ?? {})
        .flat()
        .filter((group) => group.tabOrder.length === 0)
    ).toEqual([])
    expect(afterSleep.sleepingAgentSessionsByPaneKey?.[paneKey]?.providerSession.id).toBe(
      'agent-session-1'
    )
    expect(framedGroups(afterSleep, slept.views)).toEqual([groupId, 'empty-1'])

    const woke = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterSleep,
      { type: 'wake', workspace: WS, paneKeys: [paneKey], recordOnly: true },
      slept.views
    )
    expect(woke.value.ok).toBe(true)
    const afterWake = woke.session!
    expect(afterWake.sleepingAgentSessionsByPaneKey?.[paneKey]).toBeUndefined()
    expect(framedGroups(afterWake, woke.views)).toEqual([groupId, 'empty-1'])
  })

  it('invalidates layout projection when deleting a workspace that holds only a lone chooser', async () => {
    const dir = tempProfileDir()
    const store = await openTopologyStore(dir, emptyTerminalSessionProfile())
    const projection = new WorkspaceLayoutProjection({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })
    store.onWorkspaceSessionWritten((hostId, workspaces, refs) =>
      projection.invalidate(hostId, workspaces, refs)
    )

    // Chat-only workspace: open chat, split chooser, close chat -> only the lone chooser remains.
    const opened = await store.applyLayoutCommand(
      {
        type: 'openAgentSessionTab',
        workspace: FIXTURE_GIT_WORKTREE_ID,
        tabId: 'chat-1',
        sessionId: 's1',
        agent: 'claude'
      },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(opened.ok).toBe(true)
    const sourceGroup = projection.project().get(FIXTURE_GIT_WORKTREE_ID)!.layout.groups[0]!.id

    const created = await store.applyLayoutCommand(
      {
        type: 'createEmptyGroup',
        workspace: FIXTURE_GIT_WORKTREE_ID,
        groupId: 'lone-chooser',
        split: { besideGroupId: sourceGroup, direction: 'right' }
      },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(created.ok).toBe(true)

    const closed = await store.applyLayoutCommand(
      {
        type: 'closeTabs',
        workspace: FIXTURE_GIT_WORKTREE_ID,
        tabIds: ['chat-1']
      },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(closed.ok).toBe(true)
    expect(
      projection
        .project()
        .get(FIXTURE_GIT_WORKTREE_ID)
        ?.layout.groups.map((group) => group.id)
    ).toEqual(['lone-chooser'])

    // Deleting the workspace must clear both heldLayouts AND the published layout projection.
    store.removeWorkspaceSessionStateForWorktree(
      hostWorktreeTarget({ id: FIXTURE_GIT_WORKTREE_ID, hostId: LOCAL_EXECUTION_HOST_ID })
    )
    expect(store.getHeldLayouts(LOCAL_EXECUTION_HOST_ID)?.[FIXTURE_GIT_WORKTREE_ID]).toBeUndefined()
    expect(projection.project().has(FIXTURE_GIT_WORKTREE_ID)).toBe(false)
  })

  it('keeps an unrelated workspace chooser when another workspace whose file was viewed is deleted', () => {
    const otherWs = 'repo-1::/workspace/other'
    const { model } = build(testContext(), [
      { type: 'createTerminalTab', workspace: WS, tabId: 'term-1', leafId: leafId(1) },
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'ed-from-other',
        fileId: '/workspace/other/README.md',
        contentType: 'editor',
        view: {
          file: {
            worktreeId: otherWs,
            filePath: '/workspace/other/README.md',
            relativePath: 'README.md',
            language: 'markdown'
          },
          view: { mode: 'edit' }
        }
      }
    ])
    const sourceGroup = model.workspaces[WS]!.groups[0]!.id
    const withChooser = build(
      testContext(),
      [
        {
          type: 'createEmptyGroup',
          workspace: WS,
          groupId: 'empty-1',
          split: { besideGroupId: sourceGroup, direction: 'right' }
        }
      ],
      model
    ).model

    const afterDelete = removeWorkspaces(withChooser, [otherWs])
    expect(checkWorkspaceLayoutModelRules([afterDelete])).toEqual([])
    expect(afterDelete.workspaces[WS]?.groups.map((group) => group.id)).toEqual([
      sourceGroup,
      'empty-1'
    ])
  })
})

describe('relaunch and downgrade profile persistence', () => {
  it('writes no empty groups or landing marks to disk and loads cleanly without held context', async () => {
    const dir = tempProfileDir()
    const store = await openTopologyStore(dir, emptyTerminalSessionProfile())
    const ws = FIXTURE_GIT_WORKTREE_ID

    const opened = await store.applyLayoutCommand(
      { type: 'createTerminalTab', workspace: ws, tabId: 'tab-1', leafId: leafId(1) },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(opened.ok).toBe(true)
    const sourceGroup = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).tabGroups?.[ws]?.[0]?.id
    expect(sourceGroup).toBeDefined()

    // Create two choosers, open an editor into the second, keep the first empty.
    const c1 = await store.applyLayoutCommand(
      {
        type: 'createEmptyGroup',
        workspace: ws,
        groupId: 'empty-kept',
        split: { besideGroupId: sourceGroup!, direction: 'right' }
      },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(c1.ok).toBe(true)

    const c2 = await store.applyLayoutCommand(
      {
        type: 'createEmptyGroup',
        workspace: ws,
        groupId: 'filled-group',
        split: { besideGroupId: sourceGroup!, direction: 'down' }
      },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(c2.ok).toBe(true)

    const filled = await store.applyLayoutCommand(
      {
        type: 'openEditorTab',
        workspace: ws,
        tabId: 'ed-1',
        fileId: '/fixture/local/README.md',
        contentType: 'editor',
        groupId: 'filled-group',
        file: {
          filePath: '/fixture/local/README.md',
          relativePath: 'README.md',
          language: 'markdown'
        }
      },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(filled.ok).toBe(true)

    // Cold reopen (relaunch) drops the empty chooser and reads only the filled groups.
    const reopened = await reopenTopologyStore(store, dir)
    const persisted = reopened.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    expect(JSON.stringify(persisted)).not.toContain('empty-kept')
    expect(JSON.stringify(persisted)).not.toContain('landingFor')
    expect(
      Object.values(persisted.tabGroups ?? {})
        .flat()
        .filter((group) => group.tabOrder.length === 0)
    ).toEqual([])

    // Downgrade read (no held context): zero repair changes and both filled groups intact.
    const downgradeRead = loadWorkspaceLayout(
      LOCAL_EXECUTION_HOST_ID,
      persisted,
      nameBasedLoadContext()
    )
    expect(downgradeRead.changes).toEqual([])
    expect(downgradeRead.layout.workspaces[ws]?.groups.map((group) => group.id)).toEqual([
      sourceGroup,
      'filled-group'
    ])
  })
})
