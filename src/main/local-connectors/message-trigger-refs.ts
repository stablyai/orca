// A saved rule's places, topic and people as the refs and ids this host's own chat app hears them by.
import {
  isLocalChatTrigger,
  type AutomationEventTrigger,
  type AutomationLocalChatTrigger
} from '#shared/automation-event-triggers'
import { withTriggerNames } from '#shared/automation-trigger-filters'
import { botLarkApps, botTelegramBots, type Bot } from '#shared/bot-types'
import { getLocalChatActions, type LocalChatActionRuntime } from './chat-actions'

export type LocalTriggerRole = 'place' | 'subject' | 'person'

/** What a person or bot wrote, as the value a rule keeps; throws, in words, when it names no one thing. */
export type LocalTriggerRef = { value: string; name?: string }

export type LocalTriggerRefLookup = (
  bot: Bot,
  on: AutomationEventTrigger[],
  saved?: readonly AutomationEventTrigger[]
) => Promise<AutomationEventTrigger[]>

/** Looks each value up, keeping what was saved: an edit never needs the app to answer again. */
export async function withLocalTriggerRefs(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  on: AutomationEventTrigger[],
  saved: readonly AutomationEventTrigger[] = []
): Promise<AutomationEventTrigger[]> {
  const savedRules = saved.filter(isLocalChatTrigger)
  const lookUp = async (
    rule: AutomationLocalChatTrigger,
    role: LocalTriggerRole,
    value: string
  ): Promise<LocalTriggerRef> => {
    const kept = savedRules.find(
      (each) =>
        each.source === rule.source &&
        (role === 'place'
          ? each.in
          : role === 'subject'
            ? [each.subject]
            : [...(each.from ?? []), ...(each.exceptFrom ?? [])]
        )?.includes(value)
    )
    const find = getLocalChatActions(rule.source)?.triggerRef
    if (kept) {
      return { value, name: kept.names?.[value] }
    }
    if (!find) {
      throw new Error(`${rule.source} isn't running on this computer, so nothing was saved.`)
    }
    return await find(runtime, bot, role, value)
  }
  return await Promise.all(
    on.map(async (rule): Promise<AutomationEventTrigger> => {
      if (!isLocalChatTrigger(rule)) {
        return rule
      }
      if (rule.subject && rule.source === 'lark') {
        throw new Error(
          "subject= doesn't work with Feishu / Lark: these rules start on new messages in a group, never on replies in a thread."
        )
      }
      const names: Record<string, string | undefined> = { ...rule.names }
      const each = async (role: LocalTriggerRole, values: readonly string[] | undefined) => {
        const found = await Promise.all((values ?? []).map((value) => lookUp(rule, role, value)))
        found.forEach(({ value, name }) => (names[value] = name ?? names[value]))
        return [...new Set(found.map(({ value }) => value))].sort()
      }
      const [places, [subject], from, exceptFrom] = await Promise.all([
        each('place', rule.in),
        each('subject', rule.subject ? [rule.subject] : []),
        each('person', rule.from),
        each('person', rule.exceptFrom)
      ])
      // People have another id in each app, so a rule listens through the one its group is in.
      // Telegram's people are the same in all.
      const refs = [...places, ...(subject ? [subject] : []), ...from, ...exceptFrom]
      const apps = new Set(refs.flatMap((ref) => ref.split(':')[1] ?? []))
      const linked = (rule.source === 'lark' ? botLarkApps(bot) : botTelegramBots(bot)).length
      if (apps.size > 1 || (!places.length && !subject && linked > 1)) {
        throw new Error(
          rule.source === 'lark'
            ? 'This bot has several Feishu / Lark apps, and a rule listens through one: name its group with in=, and people as that same app lists them in `orca lark find`.'
            : 'This bot has several Telegram connections, and a rule listens through one: name its group with in=, or its topic with subject= alone.'
        )
      }
      const holdsTopic = (place: string) =>
        place.endsWith(':workspace') || subject?.startsWith(`${place}:`)
      if (subject && places.length && !places.some(holdsTopic)) {
        throw new Error('subject= names a topic outside in=. Leave in= out.')
      }
      return withTriggerNames(
        {
          ...rule,
          ...(places.length ? { in: places } : {}),
          ...(subject ? { subject } : {}),
          ...(from.length ? { from } : {}),
          ...(exceptFrom.length ? { exceptFrom } : {})
        },
        names
      )
    })
  )
}
