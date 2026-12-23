// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { AttachedWorktreeCards } from '../../AttachedWorktreeCards'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const NAME = 'Test the restore'
const working = { agentType: 'codex', state: 'working', minutesAgo: 5 } as const
const failed = { agentType: 'antigravity', state: 'done', minutesAgo: 5, failed: true } as const
const finished = { agentType: 'claude', state: 'done', minutesAgo: 1 } as const
const asking = { agentType: 'claude', state: 'waiting', minutesAgo: 9 } as const

type Case = [string, WorkspaceSeed['agents'], Worktree['createdWithAgent'], string | null]

it.each<Case>([
  ['its only agent', [finished], undefined, 'Claude'],
  ['a waiting agent over a failed one', [failed, asking], undefined, 'Claude'],
  ['a failed agent over a working one', [working, failed], undefined, 'Antigravity'],
  ['a working agent over a finished one', [working, finished], undefined, 'Codex'],
  ['the last agent to finish', [{ ...working, state: 'done' }, finished], undefined, 'Claude'],
  [
    'the agent that finished over one that only started',
    [
      { ...finished, minutesAgo: 9 },
      { agentType: 'codex', state: 'done', minutesAgo: 1, onlyStarted: true }
    ],
    undefined,
    'Claude'
  ],
  ['the agent it started with once its chat is closed', [], 'codex', 'Codex'],
  [
    'the agent it started with over an unidentified one',
    [{ ...finished, agentType: 'unknown' }],
    'codex',
    'Codex'
  ],
  ['an empty space when no agent is known', [], undefined, null]
])('a worker row shows %s before its name', (_, agents, createdWithAgent, expected) => {
  const now = Date.UTC(2026, 0, 5, 12)
  vi.useFakeTimers({ now })
  const seed: WorkspaceSeed = { id: 'worker', name: NAME, agents }
  const worktree: Worktree = { ...makeWorktree(seed, now), hostId: 'local', createdWithAgent }
  seedWorkspaces([seed], now)
  useAppStore.setState({
    settings: getDefaultSettings('/home/fixture'),
    worktreesByRepo: { [FIXTURE_REPO.id]: [worktree] }
  })

  const { container, getByText } = render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={[worktree]}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
        lineOwnerHostId="local"
      />
    </TooltipProvider>
  )

  const logo = container.querySelector('[data-worktree-card-line-agent]')
  expect(logo?.getAttribute('aria-label') ?? null).toBe(expected)
  expect(logo?.childElementCount).toBe(expected ? 1 : 0)
  // The space comes first even when empty, so every name starts at the same place.
  expect(logo?.previousElementSibling).toBeNull()
  expect(logo?.parentElement?.contains(getByText(NAME))).toBe(true)
})
