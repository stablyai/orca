// Empty split group contracts across multi-chooser splits, multi-window visibility, anchor moves,
// window reloads, workspace sleep/wake, workspace deletion, and downgrade persistence.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { clientLayoutVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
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
import { projectLandingGroups } from '../../../runtime/rpc/workspace-client-views/landing-group-layout-projection'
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

function visibleGroupsFor(
  session: WorkspaceSessionState,
  held: PartitionHeldLayout | undefined,
  viewer: string | undefined
): string[] {
  const workspace = load(session, held).layout.workspaces[WS]
  if (!workspace) {
    return []
  }
  const published = publishWorkspaceLayout(workspace, LOCAL_EXECUTION_HOST_ID)
  return projectLandingGroups(published, viewer).groups.map((group) => group.id)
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
        split: { besideGroupId: groupId, direction: 'right' },
        landingFor: 'view-a'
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
        split: { besideGroupId: 'empty-1', direction: 'right' },
        landingFor: 'view-a'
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
        split: { besideGroupId: sourceGroup, direction: 'right' },
        landingFor: 'view-a'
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
        split: { besideGroupId: 'empty-1', direction: 'right' },
        landingFor: 'view-a'
      },
      closed.views
    )
    expect(splitAgain.value.ok).toBe(true)

    const loaded = load(splitAgain.session ?? afterClose, splitAgain.views).layout
    expect(checkWorkspaceLayoutModelRules([loaded])).toEqual([])
    expect(loaded.workspaces[WS]?.groups.map((group) => group.id)).toEqual(['empty-1', 'empty-2'])
  })
})

describe('multi-window and phone visibility', () => {
  it('shows a chooser only to its creator until its first tab lands, then to both windows and phone', () => {
    const { session, groupId } = sessionWithTerminals(1)
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' },
        landingFor: 'view-a'
      },
      {},
      { visibility: clientLayoutVisibility(true, 'view-a') }
    )
    expect(created.value.ok).toBe(true)
    const afterCreate = created.session ?? session

    expect(visibleGroupsFor(afterCreate, created.views, 'view-a')).toEqual([groupId, 'empty-1'])
    expect(visibleGroupsFor(afterCreate, created.views, 'view-b')).toEqual([groupId])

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

    // First tab lands in the chooser: both windows and phone now see the group.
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
      created.views,
      { visibility: clientLayoutVisibility(true, 'view-a') }
    )
    expect(opened.value.ok).toBe(true)
    const afterOpen = opened.session!

    expect(visibleGroupsFor(afterOpen, opened.views, 'view-a')).toEqual([groupId, 'empty-1'])
    expect(visibleGroupsFor(afterOpen, opened.views, 'view-b')).toEqual([groupId, 'empty-1'])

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

  it('keeps a held chooser hidden from another window after moveTab moves an unrelated tab', () => {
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
        split: { besideGroupId: groupId, direction: 'right' },
        landingFor: 'view-a'
      },
      splitG2.views,
      { visibility: clientLayoutVisibility(true, 'view-a') }
    )
    expect(created.value.ok).toBe(true)

    const moved = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? afterG2,
      { type: 'moveTab', workspace: WS, tabId: 'tab-1', toGroupId: group2, index: 0 },
      created.views,
      { visibility: clientLayoutVisibility(true, 'view-b') }
    )
    expect(moved.value.ok).toBe(true)

    expect(visibleGroupsFor(moved.session!, moved.views, 'view-a')).toEqual([
      groupId,
      group2,
      'empty-1'
    ])
    expect(visibleGroupsFor(moved.session!, moved.views, 'view-b')).toEqual([groupId, group2])
  })

  it('keeps a held chooser hidden from another window after splitGroup splits another tab', () => {
    const { session, groupId } = sessionWithTerminals(2)
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' },
        landingFor: 'view-a'
      },
      {},
      { visibility: clientLayoutVisibility(true, 'view-a') }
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
      created.views,
      { visibility: clientLayoutVisibility(true, 'view-b') }
    )
    expect(splitOther.value.ok).toBe(true)
    const group2 = splitOther.value.ok ? splitOther.value.result.groupId! : ''

    expect(visibleGroupsFor(splitOther.session!, splitOther.views, 'view-a')).toContain('empty-1')
    expect(visibleGroupsFor(splitOther.session!, splitOther.views, 'view-b')).toEqual([
      groupId,
      group2
    ])
  })
})

describe('another client closing, moving, or resizing around the anchor group', () => {
  it('does not leak the chooser to another client when that client empties the anchor group by moving its sole tab', () => {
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
        split: { besideGroupId: groupId, direction: 'right' },
        landingFor: 'view-a'
      },
      splitG2.views,
      { visibility: clientLayoutVisibility(true, 'view-a') }
    )
    expect(created.value.ok).toBe(true)

    // Client B moves G1's sole tab into G2, closing G1.
    const moved = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? afterG2,
      { type: 'moveTab', workspace: WS, tabId: 'tab-0', toGroupId: group2, index: 0 },
      created.views,
      { visibility: clientLayoutVisibility(true, 'view-b') }
    )
    expect(moved.value.ok).toBe(true)
    expect(checkWorkspaceLayoutModelRules([load(moved.session!, moved.views).layout])).toEqual([])
    expect(visibleGroupsFor(moved.session!, moved.views, 'view-b')).toEqual([group2])
  })

  it('keeps the tree valid and hides the chooser from another client when that client moves the anchor group', () => {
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
        split: { besideGroupId: groupId, direction: 'right' },
        landingFor: 'view-a'
      },
      splitG2.views,
      { visibility: clientLayoutVisibility(true, 'view-a') }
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
      created.views,
      { visibility: clientLayoutVisibility(true, 'view-b') }
    )
    expect(movedGroup.value.ok).toBe(true)
    expect(
      checkWorkspaceLayoutModelRules([load(movedGroup.session!, movedGroup.views).layout])
    ).toEqual([])
    expect(visibleGroupsFor(movedGroup.session!, movedGroup.views, 'view-b')).toEqual([
      groupId,
      group2
    ])
    expect(visibleGroupsFor(movedGroup.session!, movedGroup.views, 'view-a')).toContain('empty-1')
  })

  it('accepts another client resizing the saved split while a chooser sits on the left of the first group', () => {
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
        split: { besideGroupId: groupId, direction: 'left' },
        landingFor: 'view-a'
      },
      splitG2.views,
      { visibility: clientLayoutVisibility(true, 'view-a') }
    )
    expect(created.value.ok).toBe(true)

    // Client B sees only split(G1, G2) and drags its divider.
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
            split: { direction: 'horizontal', first: groupId, second: group2 }
          }
        ]
      },
      created.views,
      { visibility: clientLayoutVisibility(true, 'view-b') }
    )
    expect(resized.value).toEqual({ ok: true, result: {} })
  })
})

describe('reloaded window or second window opening into a workspace with a hidden lone chooser', () => {
  function workspaceWithHiddenLoneChooser() {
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
        split: { besideGroupId: sourceGroup, direction: 'right' },
        landingFor: 'view-a'
      },
      {},
      { visibility: clientLayoutVisibility(true, 'view-a') }
    )
    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? session,
      { type: 'closeTabs', workspace: WS, tabIds: ['chat-1'] },
      created.views,
      { visibility: clientLayoutVisibility(true, 'view-a') }
    )
    expect(closed.value.ok).toBe(true)
    return { session: closed.session!, views: closed.views }
  }

  it('lets a reloaded or second window open an editor file in its own root group', () => {
    const { session, views } = workspaceWithHiddenLoneChooser()
    // view-b sees no groups (empty-a is hidden) and opens a file into its own root group.
    expect(visibleGroupsFor(session, views, 'view-b')).toEqual([])

    const opened = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'ed-b',
        fileId: '/workspace/README.md',
        contentType: 'editor',
        groupId: 'root-b',
        file: { filePath: '/workspace/README.md', relativePath: 'README.md', language: 'markdown' }
      },
      views,
      { visibility: clientLayoutVisibility(true, 'view-b') }
    )
    expect(opened.value.ok).toBe(true)
    expect(visibleGroupsFor(opened.session!, opened.views, 'view-b')).toEqual(['root-b'])
  })

  it('places a reloaded or second window terminal tab in its own root group instead of hijacking the hidden chooser', () => {
    const { session, views } = workspaceWithHiddenLoneChooser()
    expect(visibleGroupsFor(session, views, 'view-b')).toEqual([])

    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createTerminalTab',
        workspace: WS,
        tabId: 'term-b',
        leafId: leafId(9),
        groupId: 'root-b'
      },
      views,
      { visibility: clientLayoutVisibility(true, 'view-b') }
    )
    expect(created.value.ok).toBe(true)
    expect(visibleGroupsFor(created.session!, created.views, 'view-b')).toEqual(['root-b'])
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
        split: { besideGroupId: groupId, direction: 'right' },
        landingFor: 'view-a'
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
    expect(visibleGroupsFor(afterSleep, slept.views, 'view-a')).toEqual([groupId, 'empty-1'])

    const woke = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterSleep,
      { type: 'wake', workspace: WS, paneKeys: [paneKey], recordOnly: true },
      slept.views
    )
    expect(woke.value.ok).toBe(true)
    const afterWake = woke.session!
    expect(afterWake.sleepingAgentSessionsByPaneKey?.[paneKey]).toBeUndefined()
    expect(visibleGroupsFor(afterWake, woke.views, 'view-a')).toEqual([groupId, 'empty-1'])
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
        split: { besideGroupId: sourceGroup, direction: 'right' },
        landingFor: 'view-a'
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
          split: { besideGroupId: sourceGroup, direction: 'right' },
          landingFor: 'view-a'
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
        split: { besideGroupId: sourceGroup!, direction: 'right' },
        landingFor: 'view-a'
      },
      [LOCAL_EXECUTION_HOST_ID]
    )
    expect(c1.ok).toBe(true)

    const c2 = await store.applyLayoutCommand(
      {
        type: 'createEmptyGroup',
        workspace: ws,
        groupId: 'filled-group',
        split: { besideGroupId: sourceGroup!, direction: 'down' },
        landingFor: 'view-a'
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
