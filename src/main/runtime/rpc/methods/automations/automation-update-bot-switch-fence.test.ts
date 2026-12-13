import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationBotTarget } from '../../../../../shared/automation-bot-target'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import type { RpcContext } from '../../core'
import { RuntimeAutomationController } from '../../../integrations/automations/runtime-automation-controller'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { AUTOMATION_METHODS } from './automations'

const READ_BOT: AutomationBotTarget = { botId: 'bot-a', runsIn: 'new', resultsTo: 'chat' }
const NEXT_BOT: AutomationBotTarget = { botId: 'bot-b', runsIn: 'new', resultsTo: 'chat' }

function automation(bot: AutomationBotTarget): Automation {
  return {
    id: 'auto-1',
    name: 'Nightly',
    prompt: 'Tidy the repo',
    precheck: null,
    agentId: 'codex',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'folder:w1',
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 0,
    enabled: true,
    nextRunAt: 0,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 0,
    createdAt: 0,
    updatedAt: 0,
    bot
  }
}

/** Applies an automation.update the way the server does, against the host's current rows. */
async function applyUpdate(rows: Automation[], unchangedSince: { bot: AutomationBotTarget }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot-switch update only lists, reads bots and settings, and writes the one automation.
  const store = {
    listAutomations: () => rows,
    getBots: () => [makeTestBot({ id: 'bot-b', name: 'Other' })],
    getSettings: () => ({}),
    updateAutomation: (id: string, updates: { bot?: AutomationBotTarget }) => {
      const index = rows.findIndex((row) => row.id === id)
      const current = rows[index]
      if (!current) {
        throw new Error('Automation not found.')
      }
      const next = updates.bot ? { ...current, bot: updates.bot } : current
      rows[index] = next
      return next
    }
  } as unknown as RuntimeStore
  const controller = new RuntimeAutomationController(store, {
    showRepo: () => Promise.reject(new Error('unused')),
    showManagedWorktree: () => Promise.reject(new Error('unused'))
  })
  const update = AUTOMATION_METHODS.find((method) => method.name === 'automation.update')
  if (!update?.params) {
    throw new Error('automation.update is missing')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads the live automation and updateAutomation, and no caller chat.
  const context = {
    runtime: {
      showAutomation: (id: string) => {
        const row = rows.find((entry) => entry.id === id)
        if (!row) {
          throw new Error('Automation not found.')
        }
        return row
      },
      updateAutomation: (
        id: string,
        updates: Parameters<RuntimeAutomationController['update']>[1],
        options?: Parameters<RuntimeAutomationController['update']>[2]
      ) => controller.update(id, updates, options)
    }
  } as unknown as RpcContext
  const parsed = update.params.parse({
    id: 'auto-1',
    unchangedSince,
    updates: { bot: NEXT_BOT }
  })
  await update.handler(parsed, context)
}

describe('automation.update bot switch', () => {
  it('refuses a switch after a chat was saved, and keeps that chat', async () => {
    const rows = [automation({ ...READ_BOT, chat: { sessionId: 'chat-saved' } })]
    await expect(applyUpdate(rows, { bot: READ_BOT })).rejects.toThrow('automation_changed')
    expect(rows[0]?.bot).toEqual({
      botId: 'bot-a',
      runsIn: 'new',
      resultsTo: 'chat',
      chat: { sessionId: 'chat-saved' }
    })
  })

  it('switches when the read still matches', async () => {
    const rows = [automation({ ...READ_BOT })]
    await applyUpdate(rows, { bot: { ...READ_BOT } })
    expect(rows[0]?.bot).toEqual({ botId: 'bot-b', runsIn: 'new', resultsTo: 'chat' })
  })
})
