import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationRunMessage } from '#shared/automations/automation-run-message'
import { botMessageBody } from '../runs/bot-run-message-body'
import { createBotTurnNotes } from './bot-turn-notes'

const DUE = Date.UTC(2026, 11, 24, 8)
const MINUTE = 60_000

afterEach(() => void vi.useRealTimers())

async function noteFor(
  minutesLate: number,
  text: string,
  trigger: AutomationRunMessage['trigger']
) {
  vi.useFakeTimers({ toFake: ['Date'], now: DUE + minutesLate * MINUTE })
  const notes = createBotTurnNotes({
    audience: () => ({ kind: 'owner' }),
    agent: () => 'claude',
    recentChats: async () => null,
    activeWork: async () => ({ text: '', key: '' }),
    bot: () => null,
    routeIdleItems: () => undefined
  })
  const automation = {
    id: 'reminder',
    name: 'Reminder',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 0,
    dtstart: 0,
    rrule: '',
    workspaceId: null
  }
  const automationRun = {
    runId: 'run-1',
    automation,
    trigger,
    scheduledFor: DUE,
    instructionsLength: text.length
  }
  return (await notes.turnNote('chat', 'bot', botMessageBody(text, { automationRun })))?.text
}

// #83913: a reminder that waited hours in its chat gave the agent the time it was due as the time now.
it('tells a reminder that starts late what time it is', async () => {
  const late = await noteFor(280, 'Check the build.', 'scheduled')
  expect(late).toContain('2026-12-24T12:40:00.000Z')
  expect(late).toContain('2026-12-24T08:00:00.000Z')

  expect(await noteFor(4, 'Check the build.', 'scheduled')).toBeUndefined()
  expect(await noteFor(280, '/compact', 'scheduled')).toBeUndefined()
  // A Rerun is told to read its dates from the time it was due.
  expect(await noteFor(280, 'Check the build.', 'manual')).toBeUndefined()
})
