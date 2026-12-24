// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { NativeChatInSubagentSheet } from '../subagents/native-chat-subagent-sheet-context'
import { NativeChatConversationLinkContext } from './native-chat-markdown-conversation-links'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const PANE_KEY = 'chat:session-1'
const ROOT_ID = '3c401861-74d5-4478-9167-e6ae792e3773'
const SUBAGENT_ID = 'ce00f905-874b-4e33-85e8-358bdd2f1e03'
const UNKNOWN_ID = '00000000-0000-0000-0000-000000000000'

let mockedStatusEntry: AgentStatusEntry | undefined

vi.mock('@/runtime/agent-status/use-agent-status', () => ({
  useAgentStatusSelector: <T,>(
    paneKey: string | null | undefined,
    select: (entry: AgentStatusEntry | undefined) => T
  ): T => select(paneKey === PANE_KEY ? mockedStatusEntry : undefined)
}))

function rosterWith(...ids: string[]): StructuredAgentSubagentRoster {
  return new Map(
    ids.map((id, index) => [
      id,
      {
        entry: { id, label: `Worker ${index + 1}`, state: 'completed' },
        rosterItemId: `roster-${index}`,
        rosterPosition: { sequence: index + 1, index: 0 },
        rosterRevision: 1
      }
    ])
  )
}

afterEach(() => {
  cleanup()
  mockedStatusEntry = undefined
  vi.restoreAllMocks()
})

describe('NativeChatMarkdown conversation:// links', () => {
  it('renders plain words outside a structured chat context', () => {
    const { container } = render(
      <NativeChatMarkdown
        content={`See [Codebase Researcher](conversation://${SUBAGENT_ID}) for details.`}
        variant="document"
      />
    )
    expect(container.textContent).toBe('See Codebase Researcher for details.')
    expect(container.querySelector('a')).toBeNull()
  })

  it('opens a known subagent in the native subagent sheet on click and keyboard activation', () => {
    const open = vi.fn()
    render(
      <NativeChatConversationLinkContext
        value={{ paneKey: PANE_KEY, open, subagentRoster: rosterWith(SUBAGENT_ID) }}
      >
        <NativeChatMarkdown
          content={`Review [Codebase Researcher](conversation://${SUBAGENT_ID}) and [Other](conversation://${UNKNOWN_ID}).`}
          variant="document"
        />
      </NativeChatConversationLinkContext>
    )

    const link = screen.getByRole('link', { name: 'Codebase Researcher' })
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith(SUBAGENT_ID)

    fireEvent.keyDown(link, { key: 'Enter' })
    expect(open).toHaveBeenCalledTimes(2)

    fireEvent.keyDown(link, { key: ' ' })
    expect(open).toHaveBeenCalledTimes(3)

    expect(screen.queryByRole('link', { name: 'Other' })).toBeNull()
  })

  it('closes the subagent sheet when clicking a link to the root conversation inside the sheet', () => {
    const open = vi.fn()
    mockedStatusEntry = {
      state: 'done',
      prompt: '',
      stateStartedAt: 1,
      paneKey: PANE_KEY,
      stateHistory: [],
      updatedAt: 1,
      providerSession: { key: 'conversation_id', id: ROOT_ID }
    }

    render(
      <NativeChatConversationLinkContext
        value={{ paneKey: PANE_KEY, open, subagentRoster: rosterWith(SUBAGENT_ID) }}
      >
        <NativeChatInSubagentSheet value>
          <NativeChatMarkdown
            content={`Back to [Main session](conversation://${ROOT_ID}).`}
            variant="document"
          />
        </NativeChatInSubagentSheet>
      </NativeChatConversationLinkContext>
    )

    fireEvent.click(screen.getByRole('link', { name: 'Main session' }))
    expect(open).toHaveBeenCalledWith(null)
  })
})
