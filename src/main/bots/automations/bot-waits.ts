// An agent's waits: one that ends unrun says so as a card in the chat it would have run in (its
// person's Home Chat when that is gone), and is deleted. One whose run started needs no card: its run row says so.
// Either way, each item linking the wait records how it ended.
import type { Automation, OnceWaitArchiveReason } from '#shared/automations/automation-definition'
import { onceWaitArchiveReasonForFinishedRuns } from '#shared/automations/once-wait-archive'
import { botAutomationFacts } from '#shared/bots/automations/bot-automation-rows'
import {
  itemWaitEndedByRun,
  itemWaitFacts,
  type ItemWaitEnded
} from '#shared/automations/item-wait-events'
import type { AutomationOnceEffects } from '../../automations/automation-trigger-runs'
import type { RuntimeAutomationCommands } from '../../runtime/integrations/automations/runtime-automation-commands'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appendOrcaChatCard } from '../../runtime/orca-chat-card'
import { runtimeBotChats } from '../chats/bot-chat-session'
import { botChatTakingMail } from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { automationHome } from '../access/bot-conversation-acts-for'

export function runtimeBotWaits(runtime: OrcaRuntimeService): AutomationOnceEffects {
  const chats = runtimeBotChats(runtime)
  // Never fails the expiry it reports.
  const expiredCard = async (automation: Automation): Promise<void> => {
    const target = automation.bot
    const bot =
      target && runtime.parts.bots.records.list().find((entry) => entry.id === target.botId)
    if (!target || !bot) {
      return
    }
    try {
      const chosen = target.chat
        ? await botChatTakingMail(runtime, bot, target.chat.sessionId)
        : null
      const sessionId =
        chosen?.sessionId ?? (await chats.ensure(bot.id, automationHome(runtime, bot, target)))
      appendOrcaChatCard(
        sessionId,
        {
          kind: 'wait-ended',
          automation: botAutomationFacts(automation),
          ending: { kind: 'expired', at: Date.now() }
        },
        'showing how a wait ended'
      )
    } catch (error) {
      console.warn('[bots] could not show how a wait ended', error)
    }
  }
  return waitEndEffects(runtime, expiredCard, async (automationId, reason) => {
    const current = runtime.parts.commands.automations.show(automationId)
    if (!current.once || current.archivedAt !== undefined) {
      return { removed: false, id: automationId }
    }
    await runtime.parts.commands.automations.update(automationId, {
      enabled: false,
      archivedAt: Date.now(),
      archivedReason: reason
    })
    return { removed: true, id: automationId }
  })
}

/** The runtime calls ending a wait makes. */
export type WaitEndRuntime = {
  parts: {
    commands: {
      automations: Pick<RuntimeAutomationCommands, 'show' | 'listRuns' | 'removeEndedWait'>
    }
    bots: { botItems: { waitEnded: (ended: ItemWaitEnded) => Promise<void> } }
  }
}

type SettleEndedWait = (
  automationId: string,
  reason: OnceWaitArchiveReason
) => Promise<{ removed: boolean; id: string }>

/** Archives or removes an ended wait, then records on its items how it ended. */
export function waitEndEffects(
  runtime: WaitEndRuntime,
  expiredCard: (automation: Automation) => Promise<void>,
  settleEndedWait?: SettleEndedWait
): AutomationOnceEffects {
  const settle: SettleEndedWait =
    settleEndedWait ?? ((id) => runtime.parts.commands.automations.removeEndedWait(id))
  return {
    expire: async (automation) => {
      await expiredCard(automation)
      const result = await settle(automation.id, 'expired')
      if (result.removed) {
        await runtime.parts.bots.botItems.waitEnded({
          ...itemWaitFacts(automation),
          ending: { kind: 'expired', at: Date.now() }
        })
      }
    },
    remove: async (automationId) => {
      // Read first: legacy deletion drops the wait's runs with it.
      const { ended, reason } = readWaitEndFacts(runtime, automationId)
      const result = await settle(automationId, reason)
      if (ended && result.removed) {
        await runtime.parts.bots.botItems.waitEnded(ended)
      }
      return result
    }
  }
}

/** How a wait whose run finished ended and which archive reason it carries; defaults safely on read failure. */
function readWaitEndFacts(
  runtime: WaitEndRuntime,
  automationId: string
): { ended: ItemWaitEnded | null; reason: OnceWaitArchiveReason } {
  try {
    const automation = runtime.parts.commands.automations.show(automationId)
    const runs = runtime.parts.commands.automations.listRuns(automationId)
    return {
      ended: itemWaitEndedByRun(automation, runs),
      reason: onceWaitArchiveReasonForFinishedRuns(automation, runs)
    }
  } catch {
    return { ended: null, reason: 'finished' }
  }
}
