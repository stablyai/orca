// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AttachedWorktreeCards } from '../../AttachedWorktreeCards'
import { makeWorktree, seedWorkspaces } from '../../worktree-card-slot-fixture-seeds'
import type { SlotAgentLine } from '../slots/worktree-card-slot-agent-signals'
import type { SlotLineKind } from '../slots/worktree-card-slot-signal'
import { lineAgent } from './WorktreeCardLineAgent'

afterEach(cleanup)

/** One agent whose state began at `at`; `turnRan: false` is a session that only started. */
function line(agentType: string, kind: SlotLineKind, at: number, turnRan = true): SlotAgentLine {
  const state = kind === 'needs' ? 'waiting' : kind === 'working' ? 'working' : 'done'
  const paneKey = `${agentType}-pane`
  return {
    signal: { kind, at },
    agent: {
      paneKey,
      agentType,
      rowSource: 'live',
      state,
      startedAt: 1,
      tab: {
        id: paneKey,
        ptyId: null,
        worktreeId: 'worker',
        title: agentType,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      },
      entry: {
        paneKey,
        state,
        prompt: '',
        updatedAt: at,
        stateStartedAt: at,
        stateHistory: [],
        ...(turnRan ? {} : { sessionBoundary: true })
      }
    }
  }
}

it.each<[string, SlotAgentLine[], string | undefined]>([
  ['needs you over failed', [line('codex', 'failed', 9), line('claude', 'needs', 1)], 'claude'],
  ['failed over working', [line('codex', 'working', 9), line('claude', 'failed', 1)], 'claude'],
  ['working over finished', [line('codex', 'seen', 9), line('claude', 'working', 1)], 'claude'],
  ['the last to finish', [line('codex', 'seen', 1), line('claude', 'seen', 9)], 'claude'],
  [
    'finished over only started',
    [line('codex', 'seen', 9, false), line('claude', 'seen', 1)],
    'claude'
  ],
  ['known over unidentified', [line('unknown', 'working', 9), line('claude', 'seen', 1)], 'claude'],
  ['nobody when none is identified', [line('unknown', 'working', 9)], undefined]
])('picks %s', (_, lines, expected) => {
  expect(lineAgent(lines)?.agent.agentType).toBe(expected)
})

it('names the agent a worker started with once its chat is closed', () => {
  const seed = { id: 'worker', name: 'Test the restore', agents: [] }
  seedWorkspaces([seed], 1)
  render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={[{ ...makeWorktree(seed, 1), createdWithAgent: 'codex' }]}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
      />
    </TooltipProvider>
  )
  expect(screen.queryByRole('img', { name: 'Codex' })).not.toBeNull()
})
