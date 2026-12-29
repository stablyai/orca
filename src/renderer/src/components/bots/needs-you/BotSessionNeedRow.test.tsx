// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  selectBotLinkPrompt,
  useBotLinkItemTarget
} from '@/lib/agent-session/open/bot-link-item-target'

const mocks = vi.hoisted(() => ({
  prompt: null as StructuredPromptItem | null,
  awaiting: { itemId: 'row-b', text: 'Ship it?' } as { itemId: string; text: string } | undefined
}))

vi.mock('./use-bot-session-prompt', () => ({
  useBotSessionPrompt: () => ({ prompt: mocks.prompt, respond: vi.fn(), holds: () => false })
}))
vi.mock('../../native-chat/prompts/use-structured-agent-session-async-question-skip', () => ({
  useStructuredAgentSessionAsyncQuestionSkip: () => ({
    awaiting: mocks.awaiting,
    save: vi.fn()
  })
}))

import { SessionNeedRow } from './BotSessionNeedRow'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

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
  it('selects the member immediately and publishes asyncItemId only after open succeeds', async () => {
    const gate = deferred<boolean>()
    renderRow('bot-group-member-b', () => gate.promise)
    openRow()
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    await act(async () => {
      gate.resolve(true)
    })
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined,
      asyncItemId: 'row-b'
    })
  })

  it('publishes asyncItemId for a synchronous open success', () => {
    renderRow('bot-group-member-b', () => true)
    openRow()
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined,
      asyncItemId: 'row-b'
    })
  })

  it('never publishes asyncItemId when open fails, rejects, or throws', async () => {
    renderRow('bot-group-member-b', () => Promise.resolve(false))
    openRow()
    await act(async () => {})
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    cleanup()

    renderRow('bot-group-member-b', () => Promise.reject(new Error('open failed')))
    openRow()
    await act(async () => {})
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    cleanup()

    renderRow('bot-group-member-b', () => {
      throw new Error('open failed')
    })
    openRow()
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
  })

  it('ignores an older open success after a newer click or external link update', async () => {
    const gates = [deferred<boolean>(), deferred<boolean>()]
    let call = 0
    renderRow('bot-group-member-b', () => gates[call++]!.promise)
    openRow()
    const first = useBotLinkItemTarget.getState().prompt
    openRow()
    const second = useBotLinkItemTarget.getState().prompt
    expect(second).not.toBe(first)
    await act(async () => {
      gates[0]!.resolve(true)
    })
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    await act(async () => {
      gates[1]!.resolve(true)
    })
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined,
      asyncItemId: 'row-b'
    })
    cleanup()

    const externalGate = deferred<boolean>()
    renderRow('bot-group-member-b', () => externalGate.promise)
    openRow()
    act(() => {
      selectBotLinkPrompt('other-session', 'item-x')
    })
    await act(async () => {
      externalGate.resolve(true)
    })
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'other-session',
      itemId: 'item-x'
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
