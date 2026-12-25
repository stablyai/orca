// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSubagentRoster } from '#shared/agent-session/view/structured-agent-session-subagent-roster'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { NativeChatInSubagentSheet } from '../subagents/native-chat-subagent-sheet-context'
import { NativeChatConversationLinkContext } from './native-chat-markdown-conversation-links'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const PANE_KEY = 'chat:session-1'
const ROOT_ID = '3c401861-74d5-4478-9167-e6ae792e3773'
const SUBAGENT_ID = 'ce00f905-874b-4e33-85e8-358bdd2f1e03'
const UNKNOWN_ID = '00000000-0000-0000-0000-000000000000'
const NOOP_OPEN = () => {}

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

  it('resolves and activates inline and reference-style conversation links via click, Enter, and Space while keeping unknown IDs plain', async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    render(
      <NativeChatConversationLinkContext
        value={{ paneKey: PANE_KEY, open, subagentRoster: rosterWith(SUBAGENT_ID) }}
      >
        <NativeChatMarkdown
          content={[
            `Inline [Codebase Researcher](conversation://${SUBAGENT_ID}), ref [Worker Ref][w], and [Other][u].`,
            '',
            `[w]: conversation://${SUBAGENT_ID}`,
            `[u]: conversation://${UNKNOWN_ID}`
          ].join('\n')}
          variant="document"
        />
      </NativeChatConversationLinkContext>
    )

    const inlineLink = screen.getByRole('link', { name: 'Codebase Researcher' })
    const refLink = screen.getByRole('link', { name: 'Worker Ref' })
    expect(screen.queryByRole('link', { name: 'Other' })).toBeNull()

    await user.click(inlineLink)
    refLink.focus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(open).toHaveBeenCalledTimes(3)
    expect(open).toHaveBeenNthCalledWith(1, SUBAGENT_ID)
    expect(open).toHaveBeenNthCalledWith(2, SUBAGENT_ID)
    expect(open).toHaveBeenNthCalledWith(3, SUBAGENT_ID)
  })

  it('preserves first-definition precedence when an earlier web definition shares an identifier', () => {
    const { container } = render(
      <NativeChatConversationLinkContext
        value={{ paneKey: PANE_KEY, open: NOOP_OPEN, subagentRoster: rosterWith(SUBAGENT_ID) }}
      >
        <NativeChatMarkdown
          content={[
            'See [Docs][w].',
            '',
            '[w]: https://example.com',
            `[w]: conversation://${SUBAGENT_ID}`
          ].join('\n')}
          variant="document"
        />
      </NativeChatConversationLinkContext>
    )

    const webLink = container.querySelector('a[href="https://example.com"]')
    expect(webLink).not.toBeNull()
    expect(webLink?.textContent).toBe('Docs')
  })

  it('resolves root conversation links only inside an open subagent sheet and passes null to close it', async () => {
    const user = userEvent.setup()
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

    const { rerender } = render(
      <NativeChatConversationLinkContext
        value={{ paneKey: PANE_KEY, open, subagentRoster: rosterWith(SUBAGENT_ID) }}
      >
        <NativeChatMarkdown
          content={`Back to [Main session](conversation://${ROOT_ID}).`}
          variant="document"
        />
      </NativeChatConversationLinkContext>
    )
    expect(screen.queryByRole('link', { name: 'Main session' })).toBeNull()

    rerender(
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
    await user.click(screen.getByRole('link', { name: 'Main session' }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(null)
  })

  it('keeps image fallbacks as plain text inside actionable conversation links when renderImages is false', () => {
    const { container } = render(
      <NativeChatConversationLinkContext
        value={{ paneKey: PANE_KEY, open: NOOP_OPEN, subagentRoster: rosterWith(SUBAGENT_ID) }}
      >
        <NativeChatMarkdown
          content={[
            `[![Worker](https://example.com/icon.png)](conversation://${SUBAGENT_ID})`,
            `[![Unresolved](https://example.com/other.png)](conversation://${UNKNOWN_ID})`
          ].join('\n\n')}
          variant="document"
          renderImages={false}
        />
      </NativeChatConversationLinkContext>
    )

    const conversationLink = screen.getByRole('link', { name: 'Worker' })
    // No nested anchor inside the conversation link when image rendering is disabled.
    expect(conversationLink.querySelector('a')).toBeNull()
    // Unresolved conversation link preserves the underlying image fallback link.
    const unresolvedImageLink = container.querySelector('a[href="https://example.com/other.png"]')
    expect(unresolvedImageLink).not.toBeNull()
  })
})
