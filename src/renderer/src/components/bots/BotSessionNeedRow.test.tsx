// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { useBotLinkItemTarget } from '@/lib/agent-session/open/bot-link-item-target'

const mocks = vi.hoisted(() => ({
  prompt: null as StructuredPromptItem | null,
  awaiting: { itemId: 'row-b', text: 'Ship it?' } as { itemId: string; text: string } | undefined
}))

vi.mock('./use-bot-session-prompt', () => ({
  useBotSessionPrompt: () => ({ prompt: mocks.prompt, respond: vi.fn(), holds: () => false })
}))
vi.mock('../native-chat/prompts/use-structured-agent-session-async-question-skip', () => ({
  useStructuredAgentSessionAsyncQuestionSkip: () => ({
    awaiting: mocks.awaiting,
    save: vi.fn()
  })
}))

import { SessionNeedRow } from './BotSessionNeedRow'

function renderRow(sessionId: string, onOpen: () => void | boolean | Promise<boolean>): void {
  render(
    <TooltipProvider>
      <SessionNeedRow
        bot={makeTestBot()}
        needKey="need"
        title="Member"
        sessionId={sessionId}
        onOpen={onOpen}
        onApproval={() => {}}
      />
    </TooltipProvider>
  )
}

function openRow(): void {
  act(() => {
    screen.getAllByRole('button')[0]!.click()
  })
}

beforeEach(() => {
  mocks.prompt = null
  mocks.awaiting = { itemId: 'row-b', text: 'Ship it?' }
  useBotLinkItemTarget.setState({ target: null, prompt: null })
})

afterEach(cleanup)

describe('SessionNeedRow async question link', () => {
  it('clears the async jump when a group member open fails', async () => {
    renderRow('bot-group-member-b', () => Promise.resolve(false))
    openRow()
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined,
      asyncItemId: 'row-b'
    })
    await act(async () => {})
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
  })

  it('keeps the async jump for a group member when open succeeds', async () => {
    renderRow('bot-group-member-b', () => Promise.resolve(true))
    openRow()
    await act(async () => {})
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined,
      asyncItemId: 'row-b'
    })
  })

  it('does not attach asyncItemId outside a group member or beside a blocking prompt', () => {
    renderRow('side-chat-1', () => true)
    openRow()
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'side-chat-1',
      itemId: undefined
    })
    cleanup()

    mocks.prompt = {
      itemId: 'approval-1',
      revision: 1,
      sequence: 0,
      observedAt: 0,
      body: {
        kind: 'approval',
        title: 'Allow?',
        toolName: 'bash',
        detail: '{}',
        options: [{ id: 'allow-once', label: 'Allow once' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      }
    }
    renderRow('bot-group-member-b', () => true)
    openRow()
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: 'approval-1'
    })
  })
})
