// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../../shared/bots/bot-sidebar-view'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { AttachedWorktreeCards } from '../../AttachedWorktreeCards'
import { FIXTURE_REPO, makeWorktree, seedWorkspaces } from '../../worktree-card-slot-fixture-seeds'

afterEach(cleanup)

const line = (id: string, createdWithAgent?: Worktree['createdWithAgent']): Worktree => ({
  ...makeWorktree({ id, name: id, agents: [] }, 1),
  createdWithAgent
})
const runAgent = (id: string, agentType: string): void =>
  seedWorkspaces([{ id, name: id, agents: [{ agentType, state: 'working', minutesAgo: 1 }] }], 1)

/** What each row under one parent starts with, top level first. */
function renderStarts(children: Worktree[], projectBadge = false) {
  const parent = line('parent')
  seedWorkspaces([], 1)
  useAppStore.setState({
    repos: [FIXTURE_REPO],
    agentStatusByPaneKey: useAppStore.getInitialState().agentStatusByPaneKey,
    botSidebarView: {
      ...DEFAULT_BOT_SIDEBAR_VIEW,
      workerDisplay: { ...DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay, projectBadge }
    }
  })
  const { container } = render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={[parent]}
        lineageChildrenByParentIdentity={new Map([[getWorktreeHostIdentity(parent), children]])}
        compactLine
      />
    </TooltipProvider>
  )
  return () =>
    [...container.querySelectorAll('[data-bot-sidebar-line]')].map((row) => {
      const slot = row.querySelector('[data-worktree-card-line-agent]')!
      const start = slot.childElementCount
        ? 'logo'
        : slot.closest('[data-line-group-agentless]')
          ? 'name'
          : 'gap'
      return row.querySelector('[data-worktree-card-line-project]') ? `badge ${start}` : start
    })
}

it.each<[string, Worktree[], string[]]>([
  ['a single child', [line('a')], ['gap', 'name']],
  ['two children without agents', [line('a'), line('b')], ['gap', 'name', 'name']],
  ['a mixed group', [line('a'), line('b', 'codex')], ['gap', 'gap', 'logo']]
])('leaves a gap only beside a logo: %s', (_, children, expected) => {
  expect(renderStarts(children)()).toEqual(expected)
  cleanup()
  expect(renderStarts(children, true)()).toEqual(expected.map((start) => `badge ${start}`))
})

it('lines the group up again once an agent in it is identified', () => {
  const starts = renderStarts([line('a'), line('b')])
  act(() => runAgent('b', 'unknown'))
  expect(starts()).toEqual(['gap', 'name', 'name'])
  act(() => runAgent('b', 'claude'))
  expect(starts()).toEqual(['gap', 'gap', 'logo'])
})
