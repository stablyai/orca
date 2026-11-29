// An empty split group lives in main's memory only, as a placement beside saved groups: a profile an
// older build reads never holds one, and a held group whose anchor another writer closed goes alone.
import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  asLoaded,
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { pruneGroupLayout } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import { checkWorkspaceLayoutModelRules } from '../../../../shared/workspace-layout/invariants/workspace-layout-model-rules'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import {
  heldEmptyGroupsOf,
  placeHeldEmptyGroups
} from '../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  heldLayoutLoadContext,
  forgetHeldWorktrees,
  refileHeldLayouts,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import { applyCommandToSession } from './terminal-pane-admission'
import { loadLayoutCommand } from './layout-command-slice'
import {
  loadWholePartition,
  reloadWorkspaces
} from '../../../runtime/terminal/surface/workspace-layout-partition-reload'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const leaf = (groupId: string): TabGroupLayoutNode => ({ type: 'leaf', groupId })
const split = (
  first: TabGroupLayoutNode,
  second: TabGroupLayoutNode,
  direction: 'horizontal' | 'vertical' = 'horizontal',
  ratio = 0.5
): TabGroupLayoutNode => ({ type: 'split', direction, first, second, ratio })
const leafId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

function workspaceOf(tree: TabGroupLayoutNode, empty: readonly string[]): WorkspaceLayout {
  const ids: string[] = []
  const walk = (node: TabGroupLayoutNode): void => {
    if (node.type === 'leaf') {
      ids.push(node.groupId)
    } else {
      walk(node.first)
      walk(node.second)
    }
  }
  walk(tree)
  const full = ids.filter((id) => !empty.includes(id))
  return {
    worktreeId: WS,
    tabs: [],
    // Saved groups first; held ones are placed after them, as a load does.
    groups: [
      ...full.map((id) => ({ id, tabOrder: [`tab-${id}`] })),
      ...empty.map((id) => ({ id, tabOrder: [] }))
    ],
    groupLayout: tree
  }
}

function withoutEmptyGroups(workspace: WorkspaceLayout, tree: TabGroupLayoutNode | undefined) {
  return {
    ...workspace,
    groups: workspace.groups.filter((group) => group.tabOrder.length > 0),
    ...(tree ? { groupLayout: tree } : {})
  }
}

function sessionWithTerminals(count: number): { session: WorkspaceSessionState; groupId: string } {
  const commands: LayoutCommand[] = Array.from({ length: count }, (_, index) => ({
    type: 'createTerminalTab',
    workspace: WS,
    tabId: `tab-${index}`,
    leafId: leafId(index + 1)
  }))
  const { model } = build(testContext(), commands)
  return {
    session: saveWorkspaceLayout(asLoaded(model)),
    groupId: model.workspaces[WS]!.groups[0]!.id
  }
}

function load(session: WorkspaceSessionState, held?: PartitionHeldLayout) {
  return loadWorkspaceLayoutWithoutReport(LOCAL_EXECUTION_HOST_ID, session, {
    ...nameBasedLoadContext(),
    ...(held ? heldLayoutLoadContext(held) : {})
  }).layout
}

function emptyGroupsOf(session: WorkspaceSessionState) {
  return Object.values(session.tabGroups ?? {})
    .flat()
    .filter((group) => group.tabOrder.length === 0)
}

describe('held empty groups', () => {
  it.each([
    ['one chooser', split(leaf('G1'), leaf('E1')), ['E1']],
    [
      'two side by side',
      split(split(leaf('G1'), leaf('E1')), leaf('E2'), 'vertical'),
      ['E1', 'E2']
    ],
    [
      'a chooser split off another chooser, with a dragged divider',
      split(leaf('G1'), split(leaf('E1'), leaf('E2'), 'vertical', 0.3), 'horizontal', 0.7),
      ['E1', 'E2']
    ],
    [
      'a chooser beside a split branch',
      split(split(leaf('G1'), leaf('G2')), leaf('E1'), 'vertical', 0.25),
      ['E1']
    ]
  ] as const)('are placed again exactly as held: %s', (_name, tree, empty) => {
    const workspace = workspaceOf(tree, empty)
    const held = heldEmptyGroupsOf(workspace)
    // What a save keeps: the tree without the empty groups' leaves.
    const saved = pruneGroupLayout(
      tree,
      new Set(workspace.groups.filter((g) => g.tabOrder.length).map((g) => g.id))
    )
    const placed = placeHeldEmptyGroups(withoutEmptyGroups(workspace, saved), held)
    expect(placed.kept).toEqual(held)
    expect(placed.workspace.groupLayout).toEqual(tree)
    expect(placed.workspace.groups.map((group) => group.id).sort()).toEqual(
      workspace.groups.map((group) => group.id).sort()
    )
  })

  it('drop only the held groups whose anchor another writer closed', () => {
    const nested = workspaceOf(split(leaf('G1'), split(leaf('G2'), leaf('E1'))), ['E1'])
    const afterG2Closed = {
      ...withoutEmptyGroups(nested, leaf('G1')),
      groups: [{ id: 'G1', tabOrder: ['tab-G1'] }]
    }
    expect(placeHeldEmptyGroups(afterG2Closed, heldEmptyGroupsOf(nested))).toEqual({
      workspace: afterG2Closed,
      kept: []
    })

    const beside = workspaceOf(split(split(leaf('G1'), leaf('E1')), leaf('G3'), 'vertical'), ['E1'])
    const afterG1Closed: WorkspaceLayout = {
      worktreeId: WS,
      tabs: [],
      groups: [{ id: 'G3', tabOrder: ['tab-G3'] }],
      groupLayout: leaf('G3')
    }
    expect(placeHeldEmptyGroups(afterG1Closed, heldEmptyGroupsOf(beside)).kept).toEqual([])

    // While the anchor stays, the chooser stays beside it.
    const g3Closed = {
      ...withoutEmptyGroups(beside, leaf('G1')),
      groups: [{ id: 'G1', tabOrder: ['tab-G1'] }]
    }
    expect(placeHeldEmptyGroups(g3Closed, heldEmptyGroupsOf(beside)).workspace.groupLayout).toEqual(
      split(leaf('G1'), leaf('E1'))
    )
  })

  it('are never saved, and loads place them beside what another writer saved since', () => {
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
    expect(created.value).toEqual({ ok: true, result: { groupId: 'empty-1' } })
    const afterCreate = created.session ?? session
    // What an older build reads: no empty group, and a tree naming only saved groups.
    expect(emptyGroupsOf(afterCreate)).toEqual([])
    expect(load(afterCreate).workspaces[WS]!.groups.map((group) => group.id)).toEqual([groupId])

    // Another writer splits the second terminal off and drags the saved divider.
    const splitOff = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, afterCreate, {
      type: 'splitGroup',
      workspace: WS,
      tabId: 'tab-1',
      besideGroupId: groupId,
      direction: 'down'
    }).session!
    const savedSplit = splitOff.tabGroupLayouts![WS]!
    if (savedSplit.type !== 'split') {
      throw new Error('expected the saved split')
    }
    const dragged: WorkspaceSessionState = {
      ...splitOff,
      tabGroupLayouts: { ...splitOff.tabGroupLayouts, [WS]: { ...savedSplit, ratio: 0.2 } }
    }
    expect(emptyGroupsOf(dragged)).toEqual([])
    const loaded = load(dragged, created.views)
    expect(checkWorkspaceLayoutModelRules([loaded])).toEqual([])
    const tree = loaded.workspaces[WS]!.groupLayout!
    expect(tree).toMatchObject({ type: 'split', ratio: 0.2 })
    expect(loaded.workspaces[WS]!.groups.map((group) => group.id)).toContain('empty-1')
  })

  it('keep a lone chooser whose workspace has no saved record, until it closes', () => {
    const { model } = build(testContext(), [
      { type: 'openAgentSessionTab', workspace: WS, tabId: 'chat', sessionId: 's', agent: 'claude' }
    ])
    const session = saveWorkspaceLayout(asLoaded(model))
    // No terminal row: the case a terminal-row owner entry used to mask.
    expect(session.tabsByWorktree?.[WS]).toBeUndefined()
    const groupId = model.workspaces[WS]!.groups[0]!.id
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
    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? session,
      { type: 'closeTabs', workspace: WS, tabIds: ['chat'] },
      created.views
    )
    expect(closed.value.ok).toBe(true)
    const saved = closed.session!
    expect(
      [saved.tabsByWorktree, saved.unifiedTabs, saved.tabGroups, saved.tabGroupLayouts].some(
        (map) => map && WS in map
      )
    ).toBe(false)
    expect(load(saved, closed.views).workspaces[WS]?.groups).toEqual([
      { id: 'empty-1', tabOrder: [] }
    ])
    const gone = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      saved,
      { type: 'closeEmptyGroup', workspace: WS, groupId: 'empty-1' },
      closed.views
    )
    expect(gone.value.ok).toBe(true)
    expect(gone.views?.[WS]?.emptyGroups).toBeUndefined()
  })

  it('go when the saved groups they sit beside go, and with their repo or workspace', () => {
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
    const refiled = (workspaceSession: WorkspaceSessionState, repos: { id: string }[]) => {
      const runtime = {
        heldLayouts: new Map([[LOCAL_EXECUTION_HOST_ID, created.views!]]),
        state: { workspaceSession, repos }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refile reads only these fields.
      refileHeldLayouts(runtime as unknown as Parameters<typeof refileHeldLayouts>[0])
      return runtime.heldLayouts.get(LOCAL_EXECUTION_HOST_ID)?.[WS]?.emptyGroups
    }
    const repos = [{ id: getRepoIdFromWorktreeId(WS) }]
    expect(refiled(created.session ?? session, repos)).toHaveLength(1)
    expect(
      refiled({ ...(created.session ?? session), tabGroups: {}, tabGroupLayouts: {} }, repos)
    ).toBeUndefined()
    // A lone chooser has no anchor to lose: its repo's removal takes it.
    const lone = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? session,
      { type: 'closeTabs', workspace: WS, tabIds: ['tab-0'] },
      created.views
    )
    const runtime = {
      heldLayouts: new Map([[LOCAL_EXECUTION_HOST_ID, lone.views!]]),
      state: { workspaceSession: lone.session!, repos: [] }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refile reads only these fields.
    refileHeldLayouts(runtime as unknown as Parameters<typeof refileHeldLayouts>[0])
    expect(runtime.heldLayouts.get(LOCAL_EXECUTION_HOST_ID)?.[WS]).toBeUndefined()

    const removed = {
      heldLayouts: new Map<ExecutionHostId, PartitionHeldLayout>([
        [LOCAL_EXECUTION_HOST_ID, created.views!]
      ])
    }
    expect(forgetHeldWorktrees(removed, LOCAL_EXECUTION_HOST_ID, [WS])).toBe(true)
    expect(removed.heldLayouts.get(LOCAL_EXECUTION_HOST_ID)?.[WS]).toBeUndefined()
  })

  it('keep every empty group once the last tab beside them closes', () => {
    const lone: WorkspaceLayout = {
      worktreeId: WS,
      tabs: [],
      groups: [
        { id: 'E1', tabOrder: [] },
        { id: 'E2', tabOrder: [] }
      ],
      groupLayout: split(leaf('E1'), leaf('E2'))
    }
    const held = heldEmptyGroupsOf(lone)
    expect(held.map((entry) => entry.groupId)).toEqual(['E1', 'E2'])
    const empty: WorkspaceLayout = { worktreeId: WS, tabs: [], groups: [] }
    expect(placeHeldEmptyGroups(empty, held).workspace).toEqual(lone)
  })
})

describe('a lone chooser held in one workspace', () => {
  it('leaves other workspaces’ commands and reloads sliced', () => {
    const OTHER = 'repo-1::/Users/dev/other'
    const { model } = build(testContext(), [
      { type: 'createTerminalTab', workspace: WS, tabId: 'tab-0', leafId: leafId(1) },
      { type: 'createTerminalTab', workspace: OTHER, tabId: 'tab-1', leafId: leafId(2) }
    ])
    const session = saveWorkspaceLayout(asLoaded(model))
    const held: PartitionHeldLayout = {
      'repo-1::/Users/dev/lone': { emptyGroups: [{ groupId: 'E' }] }
    }
    const context = { ...nameBasedLoadContext(), ...heldLayoutLoadContext(held) }
    const command = {
      type: 'renameTab',
      workspace: WS,
      tabId: 'tab-0',
      kind: 'custom',
      title: 'x'
    } as const
    const { loaded, sliced } = loadLayoutCommand(LOCAL_EXECUTION_HOST_ID, session, command, context)
    expect(sliced).toBe(true)
    expect(Object.keys(loaded.layout.workspaces)).toEqual([WS])

    const whole = loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, context)
    expect(Object.keys(whole.loaded.layout.workspaces)).toEqual([
      WS,
      OTHER,
      'repo-1::/Users/dev/lone'
    ])
    expect(whole.refs).toBeDefined()
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      whole,
      session,
      new Set([WS]),
      context
    )
    expect(reloaded?.keys).toEqual([WS])
    expect(Object.keys(reloaded!.load.loaded.layout.workspaces)).toContain(
      'repo-1::/Users/dev/lone'
    )
  })
})
