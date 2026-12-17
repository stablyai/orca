import { expect, it } from 'vitest'
import { pairedAutomationCard } from '../../runtime/rpc/methods/structured-sessions/subscriptions/paired-automation-card'
import type { AgentJournalAutomationSavedItem } from '../../../shared/agent-journal-orca-card-items'
import { AutomationBotTarget } from '../../../shared/rpc-contract/automation-bot-params'
import {
  historyContentBytes,
  measureHistoryItem
} from '../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { storedItemBody } from './durable-rows/journal-storage-schema'

it('round-trips the owner DM as a legacy-readable label that cannot authorize delivery', () => {
  const bot = AutomationBotTarget.parse({ botId: 'bot', runsIn: 'new', resultsTo: 'owner' })
  const body: AgentJournalAutomationSavedItem = {
    kind: 'automation-saved',
    change: 'created',
    automation: {
      id: 'job',
      name: 'Job',
      enabled: true,
      nextRunAt: 1,
      updatedAt: 1,
      dtstart: 1,
      rrule: '',
      workspaceId: null,
      bot: { botId: 'bot' }
    },
    resultsTo: bot.resultsTo
  }
  const stored = storedItemBody.parse(JSON.parse(JSON.stringify(body)))
  const item = { itemId: 'item', sequence: 1, revision: 1, observedAt: 1, body }
  const wire = pairedAutomationCard(item)
  expect(wire.body).toEqual({ ...stored, resultsTo: { label: 'your DM' } })
  expect(historyContentBytes([measureHistoryItem(item)], [], new Map())).toBe(
    Buffer.byteLength(JSON.stringify(wire))
  )
  expect(item.body).toEqual(stored)
  expect(stored).toMatchObject({ resultsTo: 'owner' })
  if (wire.body.kind !== 'automation-saved') {
    throw new Error('Expected automation')
  }
  expect(AutomationBotTarget.safeParse({ ...bot, resultsTo: wire.body.resultsTo }).success).toBe(
    false
  )
})
