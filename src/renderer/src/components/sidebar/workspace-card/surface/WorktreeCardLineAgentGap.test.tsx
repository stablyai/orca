// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../../shared/bots/sidebar/bot-sidebar-view'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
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
const clearAgents = (): void =>
  useAppStore.setState({
    agentStatusByPaneKey: useAppStore.getInitialState().agentStatusByPaneKey
  })

/** The sibling groups main.css reads: each group's own rows, `+` on those that show a logo. */
function renderGroups(tree: [Worktree, Worktree[]][], projectBadge = false) {
  seedWorkspaces([], 1)
  clearAgents()
  useAppStore.setState({
    repos: [FIXTURE_REPO],
    botSidebarView: {
      ...DEFAULT_BOT_SIDEBAR_VIEW,
      workerDisplay: { ...DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay, projectBadge, projectName: true }
    }
  })
  const { container } = render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={[tree[0][0]]}
        lineageChildrenByParentIdentity={
          new Map(tree.map(([parent, children]) => [getWorktreeHostIdentity(parent), children]))
        }
        compactLine
      />
    </TooltipProvider>
  )
  expect(container.querySelectorAll('[data-worktree-card-line-project]').length > 0).toBe(
    projectBadge
  )
  return () =>
    [...container.querySelectorAll('[data-line-children]')].map((group) =>
      [...group.querySelectorAll(':scope > [data-bot-sidebar-line]')]
        .map((row) => {
          expect(row.querySelector('[data-worktree-card-line-agent-space]')).not.toBeNull()
          const name = row.getAttribute('data-bot-sidebar-line')!.split('|').at(-1)
          return row.querySelector("[data-worktree-card-line-agent='logo']") ? `${name}+` : name
        })
        .join(' ')
    )
}

const top = line('top', 'codex')

it.each<[string, Worktree[], string]>([
  ['a single child', [line('a')], 'a'],
  ['two children without agents', [line('a'), line('b')], 'a b'],
  ['a mixed group', [line('a'), line('b', 'codex')], 'a b+']
])('marks which siblings show a logo: %s', (_, children, expected) => {
  expect(renderGroups([[top, children]])()).toEqual([expected])
  cleanup()
  expect(renderGroups([[top, children]], true)()).toEqual([expected])
})

it('keeps nested groups apart, and a loop back to an ancestor out', () => {
  const [a, b, inner] = [line('a'), line('b'), line('inner', 'claude')]
  const groups = renderGroups([
    [top, [a, b]],
    [a, [inner]],
    [inner, [top, line('leaf')]]
  ])
  expect(groups()).toEqual(['a b', 'inner+', 'leaf'])
})

it('follows an agent that is identified later and then goes away', () => {
  const groups = renderGroups([[top, [line('a'), line('b')]]])
  act(() => runAgent('b', 'unknown'))
  expect(groups()).toEqual(['a b'])
  act(() => runAgent('b', 'claude'))
  expect(groups()).toEqual(['a b+'])
  act(clearAgents)
  expect(groups()).toEqual(['a b'])
})

it('tells apart two computers whose workspaces share an id', () => {
  const [a, b] = [line('a'), line('b')]
  const groups = renderGroups([
    [top, [{ ...b, hostId: 'local' }, a]],
    [a, [{ ...b, hostId: 'runtime:studio' }]]
  ])
  act(() => {
    runAgent('b', 'claude')
    useAppStore.setState({
      repos: [FIXTURE_REPO, { ...FIXTURE_REPO, executionHostId: 'runtime:studio' }],
      terminalLayoutsByTabId: {
        'b-tab-0': {
          root: null,
          activeLeafId: null,
          expandedLeafId: null,
          ptyIdsByLeafId: {
            '00000000-0000-4000-8000-000000000000': toRemoteRuntimePtyId('pty', 'studio')
          }
        }
      }
    })
  })
  expect(groups()).toEqual(['b a', 'b+'])
})
