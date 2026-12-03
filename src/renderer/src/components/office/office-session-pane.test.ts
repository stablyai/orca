import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type { OfficeSession } from '../../../../shared/offices/office-record'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import {
  officeCompletionTabId,
  officeSessionPaneKey,
  officeSessionReply
} from './office-session-pane'

const WORKTREE = 'repo::/work/app'

type Projection = AppState['agentStatusByPaneKey']['projection']

/** Status rows keyed by pane: each names its tab and what the agent said last. */
function projection(
  rows: Record<
    string,
    { tabId: string; lastAssistantMessage?: string; toolOutput?: boolean; completed?: string }
  >
): Projection {
  const fake = {
    display: { roots: (worktreeId: string) => (worktreeId === WORKTREE ? Object.keys(rows) : []) },
    row: (key: string) => {
      const row = rows[key]
      return row
        ? {
            tab: { id: row.tabId },
            entry: {
              state: 'done',
              lastAssistantMessage: row.lastAssistantMessage ?? '',
              lastAssistantMessageIsToolOutput: row.toolOutput === true,
              lastCompletedAssistantMessage: row.completed
            }
          }
        : undefined
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only roots and row.
  return fake as unknown as Projection
}

function session(fields: Partial<OfficeSession>): OfficeSession {
  return {
    sessionId: 'chat-1',
    agent: 'claude',
    role: 'bot',
    worktreeId: WORKTREE,
    startedAt: 0,
    ...fields
  }
}

describe('office session replies', () => {
  it("reads a chat bot's reply from its chat pane", () => {
    const rows = projection({
      [chatPaneKey('chat-1')]: { tabId: 'chat-tab', lastAssistantMessage: 'Plan ready.' }
    })
    expect(officeSessionReply(rows, session({}))).toBe('Plan ready.')
  })

  it("reads a terminal bot's reply from the agent row its terminal tab owns", () => {
    const rows = projection({
      'other-tab:1': { tabId: 'other-tab', lastAssistantMessage: 'Not this one.' },
      'term-tab:1': { tabId: 'term-tab', lastAssistantMessage: 'Split the work in two.' }
    })
    const bot = session({ sessionId: 'terminal:term-tab', terminalTabId: 'term-tab' })
    expect(officeSessionPaneKey(rows, bot)).toBe('term-tab:1')
    expect(officeSessionReply(rows, bot)).toBe('Split the work in two.')
  })

  it('reads nothing for a terminal whose agent has not reported yet', () => {
    const bot = session({ sessionId: 'terminal:term-tab', terminalTabId: 'term-tab' })
    expect(officeSessionPaneKey(projection({}), bot)).toBe('')
    expect(officeSessionReply(projection({}), bot)).toBe('')
  })

  it('reads a tool output only once the turn completed', () => {
    const rows = projection({
      [chatPaneKey('chat-1')]: {
        tabId: 'chat-tab',
        lastAssistantMessage: 'npm test output',
        toolOutput: true,
        completed: 'All tests pass.'
      }
    })
    expect(officeSessionReply(rows, session({}))).toBe('All tests pass.')
  })
})

describe('officeCompletionTabId', () => {
  it('reads the tab a created completion names', () => {
    expect(officeCompletionTabId({ outcome: { status: 'created' }, tabId: 'web-tab' })).toBe(
      'web-tab'
    )
  })

  it('reads the tab from the outcome when a replayed create names it only there', () => {
    expect(
      officeCompletionTabId({ outcome: { status: 'created', mirroredTabId: 'web-tab' } })
    ).toBe('web-tab')
  })

  it('records nothing for a failed launch or a create that names no tab', () => {
    expect(officeCompletionTabId({ outcome: { status: 'failed', message: 'no' } })).toBeUndefined()
    expect(officeCompletionTabId({ outcome: { status: 'created' } })).toBeUndefined()
  })
})
