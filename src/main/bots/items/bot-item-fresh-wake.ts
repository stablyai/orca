// Optional fresh-context routing for routine Orca item check-backs so long Home Chats are not woken.
import { OWNER_ACTS_FOR, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import { botSystemWakeContext } from '#shared/bots/settings/bot-system-wake-policy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runtimeBotAutomationSessions } from '../runs/bot-automation-sessions'
import { BOT_ITEM_WAITING_CHECK_BACK_WHY } from './bot-item-waiting-check-back'
import type { BotItemMail } from './bot-items-schema'

const freshWakeSent = new WeakMap<object, Set<number>>()

/** True when every event in `changes` is an automated Orca 3-day Waiting check-back. */
export function isRoutineItemCheckBack(changes: BotItemMail['changes']): boolean {
  return (
    changes.length > 0 &&
    changes.every(
      ({ event }) =>
        event.kind === 'commented' &&
        event.actor.kind === 'orca' &&
        event.actor.why === BOT_ITEM_WAITING_CHECK_BACK_WHY
    )
  )
}

export function shouldRouteItemWakeToFreshContext(
  bot: Pick<Bot, 'systemWakeContext'>,
  changes: BotItemMail['changes']
): boolean {
  return botSystemWakeContext(bot.systemWakeContext) === 'new' && isRoutineItemCheckBack(changes)
}

export function formatFreshContextSystemWakePrompt(mail: {
  subject: string
  body: string
}): string {
  return [
    '[Orca: routine item check-back running in a fresh chat to keep Home Chat context compact.]',
    mail.subject,
    '',
    mail.body
  ].join('\n')
}

export function wasFreshItemWakeSent(db: object, mailId: number): boolean {
  return freshWakeSent.get(db)?.has(mailId) === true
}

/** Starts one lightweight background chat for a routine check-back digest instead of waking Home Chat. */
export async function sendRoutineItemWakeInFreshContext(
  runtime: OrcaRuntimeService,
  db: object,
  bot: Bot,
  owed: BotItemMail,
  mail: { subject: string; body: string },
  messageId: string,
  isFor: readonly BotRequestAsker[] | undefined
): Promise<boolean> {
  if (wasFreshItemWakeSent(db, owed.id)) {
    return true
  }
  try {
    await runtimeBotAutomationSessions(runtime).startConversation(bot, {
      title: mail.subject,
      text: formatFreshContextSystemWakePrompt(mail),
      actsFor: { actsFor: isFor ? [...isFor] : [...OWNER_ACTS_FOR] },
      run: { messageId, memorySource: 'Item check-back' }
    })
  } catch (error) {
    console.warn('[bots] could not start fresh-context chat for routine item check-back', error)
    return false
  }
  let seen = freshWakeSent.get(db)
  if (!seen) {
    seen = new Set()
    freshWakeSent.set(db, seen)
  }
  seen.add(owed.id)
  return true
}
