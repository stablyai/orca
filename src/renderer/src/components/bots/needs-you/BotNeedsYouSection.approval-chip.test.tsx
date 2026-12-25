// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'

const COMMAND = "printf 'escalated\\n' > /tmp/dsh-escalated.txt"
const PROMPT: StructuredPromptItem = {
  itemId: 'approval-1',
  revision: 1,
  sequence: 0,
  observedAt: 0,
  body: {
    kind: 'approval',
    title: 'Allow bash?',
    toolName: 'bash',
    detail: JSON.stringify(
      { command: COMMAND, description: 'Write outside the workspace' },
      null,
      2
    ),
    options: [{ id: 'allow-once', label: 'Allow once' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

vi.mock('./use-bot-session-prompt', () => ({
  useBotSessionPrompt: () => ({ prompt: PROMPT, respond: vi.fn(), holds: () => false })
}))
vi.mock('../../native-chat/prompts/use-structured-agent-session-async-question-skip', () => ({
  useStructuredAgentSessionAsyncQuestionSkip: () => ({ awaiting: null, save: vi.fn() })
}))
vi.mock('../automations/bot-automation-open', () => ({ openBotAutomation: vi.fn() }))

import { BotNeedsYouSection } from './BotNeedsYouSection'

afterEach(cleanup)

it("shows a pretty-printed approval's command in the Needs you row, not its opening brace", () => {
  render(
    <BotNeedsYouSection
      bot={makeTestBot()}
      asks={{
        needs: [{ kind: 'side-chat', key: 'side-chat:s1', sessionId: 's1', title: 'Escalate' }],
        stoppedForSignIn: [],
        itemOf: () => null
      }}
    />,
    { wrapper: TooltipProvider }
  )
  expect(screen.getByText(COMMAND).tagName).toBe('CODE')
})
