// @vitest-environment happy-dom
// Perf contract for PR #79818: a context holding the waiting id redrew every subagent row and fold.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentGroupBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatSubagentRun } from './NativeChatSubagentRun'
import type * as SheetContext from './native-chat-subagent-sheet-context'
import {
  createNativeChatWaitingSubagents,
  NativeChatWaitingSubagents
} from './native-chat-subagent-sheet-context'

const renders = vi.hoisted((): string[] => [])

// Each row and fold calls this hook once per render.
vi.mock('./native-chat-subagent-sheet-context', async (importOriginal) => {
  const original = await importOriginal<typeof SheetContext>()
  return {
    ...original,
    useNativeChatSubagentNeedsYou: (agents: readonly NativeChatSubagentEntry[]) => {
      renders.push(agents.map((agent) => agent.id).join('+'))
      return original.useNativeChatSubagentNeedsYou(agents)
    }
  }
})

const fold = (groupId: string, ids: string[]): NativeChatSubagentGroupBlock => ({
  type: 'subagent-group',
  groupId,
  agents: ids.map((id) => ({ id, label: `task ${id}`, state: 'working' }))
})
const FIRST = fold('turn-1', ['a1', 'a2', 'a3'])
const SECOND = fold('turn-2', ['b1', 'b2'])

it('redraws only the asking row and its fold when a wait starts, moves on and ends', () => {
  const waiting = createNativeChatWaitingSubagents()
  render(
    <NativeChatWaitingSubagents value={waiting}>
      <NativeChatSubagentRun block={FIRST} />
      <NativeChatSubagentRun block={SECOND} />
    </NativeChatWaitingSubagents>
  )
  for (const button of screen.getAllByRole('button')) {
    fireEvent.click(button)
  }
  const redrawn = (ids: string[]) => {
    renders.length = 0
    act(() => waiting.replace(ids))
    return renders.toSorted()
  }

  expect(redrawn(['a2'])).toEqual(['a1+a2+a3', 'a2'])
  expect(redrawn(['a2'])).toEqual([])
  expect(redrawn(['a2', 'a3'])).toEqual(['a3'])
  expect(redrawn(['a3'])).toEqual(['a2'])
  expect(redrawn([])).toEqual(['a1+a2+a3', 'a3'])
})
