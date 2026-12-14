// Mail already addressed to a Home wakes that chat. After the bot's agent changes, that wake has to
// replace the Home instead of replaying the old provider's context.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createChatOrcaSessionIdResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { botHomeKey } from '../../shared/bots/bot-home-of'
import { retiredBotHomeOf } from './bot-home-agent-binding'
import { readdressUnreadItemMail } from './bot-chat-replacement'
import { runtimeBotChats } from './bot-chat-session'

type ClearLineage = Parameters<typeof createChatOrcaSessionIdResolver>[0]

/** /clear root from the store's index. Without that index the id stands for itself: a full record
 *  scan does not belong on the mail path. */
export function indexedBotHomeRoot(store: ClearLineage): (sessionId: string) => string {
  if (store?.latestClearedFrom || store?.listClearedFrom) {
    return createChatOrcaSessionIdResolver(store)
  }
  return (id) => id
}

const rotating = new Set<string>()
let armed: OrcaRuntimeService | null = null

/** The runtime whose mail is being delivered. `pausedBotChatHoldsMail` sets it before a turn starts. */
export function armBotMail(runtime: { bots: { list(): readonly { id: string }[] } }): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mail delivery passes the live runtime; a partial test double fails closed in releaseArmedStaleHome.
  armed = runtime as OrcaRuntimeService
}

/** Refuse a turn when the armed runtime's Home for `sessionId` is still on the previous agent. */
export async function releaseArmedStaleHome(sessionId: string): Promise<boolean> {
  if (!armed) {
    return false
  }
  try {
    return await releaseStaleBotHome(armed, sessionId)
  } catch (error) {
    // Unreadable binding: a turn here could spend the provider the bot already left.
    console.warn('[bots] could not verify which agent a Home runs before mail', error)
    return true
  }
}

/** True when `sessionId` is a Home the bot no longer runs, and this wake must not start a turn there.
 *  The Home is replaced when it can be; a failed replace still refuses the old provider. */
export async function releaseStaleBotHome(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<boolean> {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId) ?? null
  const bot = record ? botOfHomeWorkspace(runtime.bots.list(), record.location.workspaceId) : null
  if (!store || !record || !bot) {
    return false
  }
  const rootOf = indexedBotHomeRoot(store)
  const retired = retiredBotHomeOf(bot, sessionId, record, rootOf)
  if (!retired) {
    return false
  }
  // Pause lets the running turn finish and holds mail until resume. Replacing would close that Home.
  if (bot.paused) {
    return true
  }
  const key = `${bot.id}:${botHomeKey(retired)}`
  if (rotating.has(key)) {
    return true
  }
  rotating.add(key)
  try {
    const next = await runtimeBotChats(runtime).ensure(bot.id, retired)
    // Runs move with the Home. A direct item message has no Run, so point it at the new Home and
    // drop the old delivery stamp: it has not reached that Home yet.
    readdressUnreadItemMail(runtime.getOrchestrationDb(), sessionId, next)
    runtime.redriveStructuredSessionMail(next)
    return true
  } catch (error) {
    console.warn('[bots] could not move a Home off its previous agent before mail', error)
    return true
  } finally {
    rotating.delete(key)
  }
}
