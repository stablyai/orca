import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import type { WorktreeItemRow } from '../listing/renderable-rows'
import { LineageGuidesFixturePreview } from './lineage-guides-fixture-preview'

// A nested family like the one users struggle to read: a child that has children of its own.
const TREE: { seed: WorkspaceSeed; depth: number }[] = [
  { depth: 0, seed: { id: 'wt-root', name: 'sidebar-redesign', agents: [] } },
  {
    depth: 1,
    seed: {
      id: 'wt-mid',
      name: 'new-worktree-flow',
      agents: [
        {
          agentType: 'claude',
          state: 'working',
          minutesAgo: 1,
          toolName: 'Read'
        }
      ]
    }
  },
  {
    depth: 2,
    seed: {
      id: 'wt-a',
      name: 'add-experiment-flag',
      agents: [{ agentType: 'codex', state: 'done', minutesAgo: 12, message: 'Done' }]
    }
  },
  { depth: 3, seed: { id: 'wt-a1', name: 'flag-telemetry', agents: [] } },
  { depth: 2, seed: { id: 'wt-b', name: 'fix-review-panel', agents: [] } },
  { depth: 2, seed: { id: 'wt-c', name: 'fix-agent-status', agents: [] } },
  { depth: 1, seed: { id: 'wt-sib', name: 'sidebar-docs', agents: [] } },
  {
    depth: 0,
    seed: { id: 'wt-solo', name: 'unrelated-workspace', agents: [] }
  }
]

const now = Date.now()
const worktrees = new Map<string, Worktree>(
  TREE.map(({ seed }) => [seed.id, makeWorktree(seed, now)])
)

function childIds(index: number): string[] {
  const ids: string[] = []
  for (let i = index + 1; i < TREE.length && TREE[i].depth > TREE[index].depth; i++) {
    if (TREE[i].depth === TREE[index].depth + 1) {
      ids.push(TREE[i].seed.id)
    }
  }
  return ids
}

const rows: WorktreeItemRow[] = TREE.map(({ seed, depth }, index) => {
  const children = childIds(index)
  return {
    type: 'item',
    rowKey: seed.id,
    sectionKey: 'repo-orca',
    worktree: worktrees.get(seed.id)!,
    repo: FIXTURE_REPO,
    depth,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: children.length,
    lineageChildWorktreeIds: children,
    lineageGroupKey: children.length > 0 ? seed.id : undefined,
    lineageCollapsed: false
  }
})

function setup(newCardStyle: boolean, worktreeCardSingleLine = false) {
  return () => {
    seedWorkspaces(
      TREE.map(({ seed }) => seed),
      now
    )
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/home/fixture'),
        experimentalNewWorktreeCardStyle: newCardStyle,
        worktreeCardSingleLine
      },
      worktreeCardProperties: ['status', 'branch', 'inline-agents']
    })
  }
}

export const newCardStyle = defineFixture({
  width: 300,
  setup: setup(true),
  render: () => <LineageGuidesFixturePreview rows={rows} newCardStyle />
})

export const singleLineCards = defineFixture({ ...newCardStyle, setup: setup(true, true) })

export const singleLineCardsNarrow = defineFixture({ ...singleLineCards, width: 210 })

export const legacyCardStyle = defineFixture({
  width: 300,
  setup: setup(false),
  render: () => <LineageGuidesFixturePreview rows={rows} newCardStyle={false} />
})
