import type { AutomationUpdateInput } from '#shared/automations/automation-definition'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { botAutomationSetup } from '#shared/bots/settings/bot-agent-setup'
import { assertHostBotsEnabled } from '../../../bots/access/bot-team-policy'
import type {
  AutomationBatchUpdate,
  AutomationBatchUpdateResult
} from '../../../persistence/scheduling-automations/automation-definition-update'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  assertNoBotOwnedSettings,
  botAutomationAgent,
  botAutomationTarget
} from './runtime-automation-target'

/** Why only these fields: target, run-context and session changes need the checks only a single
 *  `update` performs, so the batch path cannot carry them (except stripping a gone `bot.chat` or
 *  recording a bot's current agent). */
export type RuntimeAutomationBatchUpdate = {
  id: string
  updates: Pick<
    AutomationUpdateInput,
    'enabled' | 'createdBy' | 'agentId' | 'archivedAt' | 'archivedReason'
  > & {
    clearBotChat?: true | { home?: string }
  }
}

/**
 * The controller's `update` for many automations at once: one store write and one flush instead
 * of one per row.
 */
export async function updateRuntimeAutomations(
  store: RuntimeStore | null,
  entries: readonly RuntimeAutomationBatchUpdate[]
): Promise<AutomationBatchUpdateResult[]> {
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  if (entries.length === 0) {
    return []
  }
  const hasClearBotChat = entries.some((entry) => entry.updates.clearBotChat)
  const hasAgentId = entries.some((entry) => entry.updates.agentId !== undefined)
  let botsDisabledError: unknown = null
  if (hasClearBotChat) {
    try {
      assertHostBotsEnabled(store.getSettings())
    } catch (error) {
      botsDisabledError = error
    }
  }
  const needsLookup = hasAgentId || (hasClearBotChat && !botsDisabledError)
  const autosById = needsLookup
    ? new Map(store.listAutomations().map((entry) => [entry.id, entry]))
    : null
  const botsById = needsLookup ? new Map(store.getBots().map((entry) => [entry.id, entry])) : null
  const valid: AutomationBatchUpdate[] = []
  const slots: ({ kind: 'error'; result: AutomationBatchUpdateResult } | { kind: 'ok' })[] = []
  for (const { id, updates } of entries) {
    const patch: AutomationUpdateInput = {
      ...(updates.enabled !== undefined ? { enabled: updates.enabled } : {}),
      ...(updates.createdBy !== undefined ? { createdBy: updates.createdBy } : {}),
      ...(updates.archivedAt !== undefined ? { archivedAt: updates.archivedAt } : {}),
      ...(updates.archivedReason !== undefined ? { archivedReason: updates.archivedReason } : {})
    }
    if (updates.clearBotChat) {
      if (botsDisabledError) {
        slots.push({ kind: 'error', result: { id, error: botsDisabledError } })
        continue
      }
      const current = autosById?.get(id)
      if (!current) {
        slots.push({ kind: 'error', result: { id, error: new Error('Automation not found.') } })
        continue
      }
      if (!current.bot) {
        slots.push({
          kind: 'error',
          result: { id, error: new Error('An automation cannot move between a bot and a project.') }
        })
        continue
      }
      const bot = botsById?.get(current.bot.botId)
      if (!bot) {
        slots.push({ kind: 'error', result: { id, error: new Error('bot_not_found') } })
        continue
      }
      try {
        const { chat: _drop, ...rest } = current.bot
        const home =
          typeof updates.clearBotChat === 'object' ? updates.clearBotChat.home : undefined
        const nextBot = !rest.home && home ? { ...rest, home } : rest
        const agent = botAutomationAgent(nextBot, bot)
        assertNoBotOwnedSettings(updates, agent)
        patch.bot = nextBot
        patch.agentId = agent
        patch.workspaceId = botAutomationTarget(bot).workspaceId
      } catch (error) {
        slots.push({ kind: 'error', result: { id, error } })
        continue
      }
    } else if (updates.agentId !== undefined) {
      const current = autosById?.get(id)
      if (!current) {
        slots.push({ kind: 'error', result: { id, error: new Error('Automation not found.') } })
        continue
      }
      if (current.bot) {
        const bot = botsById?.get(current.bot.botId)
        const agent = !bot ? current.agentId : botAutomationSetup(current.bot, bot).agent
        try {
          assertNoBotOwnedSettings(updates, agent)
        } catch (error) {
          slots.push({ kind: 'error', result: { id, error } })
          continue
        }
        patch.agentId = agent
        if (bot) {
          patch.workspaceId = botAutomationTarget(bot).workspaceId
        }
      } else {
        if (!isTuiAgent(updates.agentId)) {
          slots.push({
            kind: 'error',
            result: {
              id,
              error: new Error('Custom ACP agents are currently supported only on bot automations.')
            }
          })
          continue
        }
        patch.agentId = updates.agentId
      }
    }
    valid.push({ id, updates: patch })
    slots.push({ kind: 'ok' })
  }
  const written = valid.length > 0 ? store.updateAutomations(valid) : []
  if (written.some((result) => 'automation' in result)) {
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
  }
  let cursor = 0
  return slots.map((slot) => (slot.kind === 'error' ? slot.result : written[cursor++]))
}
