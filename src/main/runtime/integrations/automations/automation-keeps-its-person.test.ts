// An edit of an automation keeps whom its runs are for, and the chat stores that with each run.
import { expect, it } from 'vitest'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { Automation, AutomationUpdateInput } from '#shared/automations/automation-definition'
import { readAutomationRunMessage } from '#shared/automations/automation-run-message'
import { AutomationBotTarget as AutomationBotTargetParam } from '#shared/rpc-contract/automation-bot-params'
import { storedAutomationRun } from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-bot-schema'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { patchBotAutomationUpdate } from './runtime-automation-bot-update'

const DANA = { kind: 'person', source: 'slack', userId: 'U_DANA', workspaceId: 'T1' } as const
const isFor = { ...DANA, role: 'member' } as const
const NOT_OWNER = { kind: 'unknown', notOwner: true } as const
const saved: AutomationBotTarget = { botId: 'ranger', runsIn: 'new', resultsTo: 'none', isFor }

async function edited(from: AutomationBotTarget, bot: AutomationBotTarget) {
  const patch: AutomationUpdateInput = { bot }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a target edit reads only the bot of the store.
  const store = {
    getSettings: () => ({}),
    getBots: () => [{ id: 'ranger', name: 'Ranger', agent: 'claude', folderWorkspaceId: 'f' }]
  } as unknown as RuntimeStore
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a target edit with no rules reads only the target.
  const current = { bot: from, agentId: 'claude' } as unknown as Automation & {
    bot: AutomationBotTarget
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no chat, place or rule is looked up here.
  const lookups = {
    webhooks: { hearing: (one: unknown) => one },
    botChat: async () => null,
    placeRefs: () => ({}),
    botHasOtherExternalReach: () => false
  } as unknown as Parameters<typeof patchBotAutomationUpdate>[0]
  await patchBotAutomationUpdate(lookups, store, current, { bot }, patch)
  return patch.bot
}

it('keeps whom its runs are for through an edit, unless the host says whom it is for now', async () => {
  const { isFor: _isFor, ...sent } = saved
  expect(await edited(saved, sent)).toEqual(saved)
  expect(await edited(sent, sent)).toEqual(sent)
  expect(await edited(saved, { ...sent, isFor: { kind: 'owner' } })).toEqual(sent)
  expect(await edited(saved, { ...sent, isFor: NOT_OWNER })).toEqual({ ...sent, isFor: NOT_OWNER })
})

it('takes it from no client, and stores it with a run', () => {
  expect(AutomationBotTargetParam.parse(saved)).not.toHaveProperty('isFor')
  const run = { runId: 'r', automation: { id: 'a', name: 'n' }, trigger: 'event' }
  for (const whom of [isFor, NOT_OWNER]) {
    const stored = storedAutomationRun.parse({
      ...run,
      automation: savedFacts,
      instructionsLength: 0,
      isFor: whom
    })
    expect(stored.isFor).toEqual(whom)
    // As a run sent again reads it back.
    expect(readAutomationRunMessage(stored)?.isFor).toEqual(whom)
  }
  const unreadable = { ...run, instructionsLength: 0, isFor: { kind: 'someone' } }
  expect(readAutomationRunMessage(unreadable)?.isFor).toEqual(NOT_OWNER)
})

const savedFacts = {
  id: 'a',
  name: 'Digest',
  enabled: true,
  nextRunAt: 1,
  updatedAt: 1,
  dtstart: 1,
  rrule: 'FREQ=DAILY',
  workspaceId: 'folder:f'
}
