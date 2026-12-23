import { afterEach, expect, it, vi } from 'vitest'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordAutomationSavedCard } from './automation-saved-card'

afterEach(() => setStructuredAgentSessionHost(null))

it("says results stay in each run, not nowhere, when each run's chat is listed", async () => {
  const appendAgentStart = vi.fn(async (_destination: unknown, _body: unknown) => true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a card is written through these two calls.
  setStructuredAgentSessionHost({
    captureAgentStartDestination: async () => ({}),
    appendAgentStart
  } as unknown as StructuredAgentSessionHost)
  const save = async (bot: Omit<AutomationBotTarget, 'botId'>) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only these fields.
    const automation = {
      id: 'a-1',
      name: 'Daily report',
      enabled: true,
      nextRunAt: 1,
      updatedAt: 1,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: null,
      bot: { botId: 'bot-1', ...bot }
    } as Automation
    appendAgentStart.mockClear()
    recordAutomationSavedCard('chat-1', 'created', automation)
    await vi.waitFor(() => expect(appendAgentStart).toHaveBeenCalledOnce())
    return appendAgentStart.mock.calls[0]![1]
  }

  expect(await save({ runsIn: 'new', resultsTo: 'none', showRunChat: true })).not.toHaveProperty(
    'resultsTo'
  )
  expect(await save({ runsIn: 'chat', resultsTo: 'none', showRunChat: true })).toMatchObject({
    resultsTo: 'none'
  })
})
