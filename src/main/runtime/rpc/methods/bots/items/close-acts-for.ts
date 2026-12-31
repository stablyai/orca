// Whom a bot's closing item was for, kept on the close so the journal says whose work it was.
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { BotItemWriter } from './items-caller'
import { readFirstMessageActsFor } from '../../orchestration/messaging/bot-first-message-acts-for'

/** Whom a close keeps: whom the item was added for, when its add could tell (no chat is read);
 *  else the writer's chat's record, else its /clear root's first message when that conversation
 *  is already open (never opening one); unknown, never the owner, when none says. */
export async function closingChatActsFor(
  context: {
    runtime: {
      parts: {
        orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
        bots: { botItems: { store: () => Pick<BotItemsRemote, 'madeActsFor'> } }
      }
    }
  },
  writer: { actor: Pick<BotItemWriter['actor'], 'chatId'> },
  uid: string
): Promise<BotRequestAsker[]> {
  try {
    // An unreadable item falls back to the chat, as before Orca kept it.
    const saved = await context.runtime.parts.bots.botItems
      .store()
      .madeActsFor(uid)
      .catch(() => null)
    if (saved) {
      return keptAskers(saved)
    }
    const db = context.runtime.parts.orchestration.getOrchestrationDb()
    const root = writer.actor.chatId
    const recorded = db.botConversationActsFor.getBotConversationActsFor(root)?.actsFor
    const host = getStructuredAgentSessionHost()
    // Started in the same tick as the check, so it takes the open handle and can't reopen one.
    const reads = !recorded && host?.hasSession(root) ? host.journalReads(root) : null
    const askers = recorded ?? (reads ? await readFirstMessageActsFor(db, reads, null) : null)
    return keptAskers(askers ?? [{ kind: 'unknown' }])
  } catch (error) {
    console.warn('[bots] could not read whom a closing chat acts for', error)
    return [{ kind: 'unknown' }]
  }
}

/** Askers as an item keeps them: only who, not where they asked. */
export function keptAskers(askers: readonly BotRequestAsker[]): BotRequestAsker[] {
  return askers.map((asker): BotRequestAsker =>
    asker.kind === 'person'
      ? {
          kind: 'person',
          source: asker.source,
          userId: asker.userId,
          ...(asker.name ? { name: asker.name } : {}),
          workspaceId: null,
          role: asker.role
        }
      : asker
  )
}
