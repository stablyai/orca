import { expect, it } from 'vitest'
import type { MovePlan } from '#shared/rpc-contract/workspace-chat-migration'
import { planMoves } from './selection'

const plan: MovePlan = {
  workspaces: [
    { key: 'a', label: 'main', kind: 'worktree' },
    { key: 'b', label: 'main', kind: 'worktree' }
  ],
  chats: [
    { id: 'one', workspace: 'a', archived: true, agent: 'codex', title: 'secret A' },
    { id: 'two', workspace: 'b', archived: false, agent: 'claude', title: 'secret B' }
  ],
  destinations: [
    { key: 'x', label: 'main', kind: 'worktree' },
    { key: 'y', label: 'main', kind: 'worktree' },
    { key: 'z', label: 'main', kind: 'folder' }
  ]
}

it('keeps identical worktree names and closed history in separate destination projects', () => {
  const jobs = planMoves(plan, {
    kind: 'all',
    mapping: [
      { from: 'b', to: 'x' },
      { from: 'a', to: 'y' }
    ]
  })
  expect(jobs.map((j) => [j.row.id, j.target.key, j.row.archived])).toEqual([
    ['one', 'y', true],
    ['two', 'x', false]
  ])
  expect(planMoves(plan, { kind: 'workspace', id: 'a', target: 'x' }).map((j) => j.row.id)).toEqual(
    ['one']
  )
})

it('refuses missing, reused and wrong-kind workspace mappings before starting any move', () => {
  for (const mapping of [
    [{ from: 'a', to: 'x' }],
    [
      { from: 'a', to: 'x' },
      { from: 'b', to: 'x' }
    ],
    [
      { from: 'a', to: 'x' },
      { from: 'b', to: 'deleted' }
    ],
    [
      { from: 'a', to: 'x' },
      { from: 'b', to: 'z' }
    ]
  ]) {
    expect(() => planMoves(plan, { kind: 'all', mapping })).toThrow()
  }
  expect(() => planMoves(plan, { kind: 'chat', id: 'missing', target: 'x' })).toThrow()
})
