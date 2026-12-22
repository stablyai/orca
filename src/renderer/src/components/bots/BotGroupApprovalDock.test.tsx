// @vitest-environment happy-dom

import { cleanup, queryAllByLabelText, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHostCapabilityState } from '../../../../shared/agent-session/capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_QUESTION_ANSWER_NOTES_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { Bot } from '../../../../shared/bot-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import type { BotGroupSession } from './BotGroupSessionReader'

const host = vi.hoisted(() => ({
  notes: 'unknown' as StructuredAgentSessionHostCapabilityState
}))

// As the real hook, a card with no host to ask reads `unknown`.
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (target: unknown, capability: string) =>
    target !== null && capability === AGENT_SESSION_QUESTION_ANSWER_NOTES_RUNTIME_CAPABILITY
      ? host.notes
      : 'unknown'
}))

afterEach(cleanup)

const bot = { id: 'bot-a', name: 'Release bot' } as Bot

const prompt: StructuredPromptItem = {
  itemId: 'item-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'question',
    question: 'Which region?',
    options: [
      { id: 'o1', label: 'EU' },
      { id: 'o2', label: 'US' }
    ],
    freeTextQuestionId: 'q1',
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

// Only what the dock reads of a member's session.
const session = {
  prompts: [prompt],
  asyncQuestion: null,
  target: { kind: 'local' },
  turnId: null,
  respond: vi.fn(async () => null),
  cancel: vi.fn(async () => {}),
  submissions: [],
  answerCards: [],
  isWorking: false
} as unknown as BotGroupSession

it("asks the member's own host whether its question card takes a note beside a choice", () => {
  host.notes = 'supported'
  const { container } = render(
    <TooltipProvider>
      <BotGroupApprovalDock
        group={{ members: [{ botId: 'bot-a', sessionId: 's1' }], replyMode: { kind: 'mentions' } }}
        messages={[]}
        sessions={new Map([['s1', session]])}
        bots={[bot]}
        post={async () => null}
        isPosting={false}
        onError={() => {}}
      />
    </TooltipProvider>
  )
  expect(queryAllByLabelText(container, 'Add a note')).toHaveLength(2)
})
