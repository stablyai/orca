import { formatBotDeepLink } from '../../../../src/shared/bot-deep-link'
import { formatEventTime } from '../../i18n/event-time-format'
import type { Translate } from '../../i18n/mobile-i18n'
import { paletteForScheme, type MobileColorScheme } from '../../theme/mobile-theme'
import type { BotWidgetBot, BotWidgetSnapshot } from './bot-widget-snapshot'

/** Past this, a state is worded as what the bot was doing: nothing has confirmed it since. */
export const BOT_WIDGET_STALE_AFTER_MS = 15 * 60_000

// Bump when the props change shape; the widget shows its placeholder for any other version.
export const BOT_WIDGET_PROPS_VERSION = 1

type BotWidgetTone = 'asking' | 'working' | 'idle' | 'old'

export type BotWidgetEntryBot = BotWidgetBot & {
  url: string
  status: string
  tone: BotWidgetTone
  /** "Updated 9:14 AM", or empty for a bot whose computer never answered. */
  updated: string
}

type BotWidgetPalette = { background: string; primary: string; secondary: string } & Record<
  BotWidgetTone,
  string
>

/** One timeline entry, fully worded: the widget extension can't import app code.
 *  Absent values are left out, never null: UserDefaults rejects NSNull. */
export type BotWidgetProps = {
  v: typeof BOT_WIDGET_PROPS_VERSION
  bots: BotWidgetEntryBot[]
  empty: string
  palettes: Record<MobileColorScheme, BotWidgetPalette>
}

/** Edit Widget's four rows, each a bot's `pick` or `BOT_WIDGET_AUTOMATIC`. */
export type BotWidgetConfiguration = Partial<
  Record<'bot1' | 'bot2' | 'bot3' | 'bot4', string | null>
>

function widgetPalette(scheme: MobileColorScheme): BotWidgetPalette {
  const palette = paletteForScheme(scheme)
  return {
    background: palette.bgPanel,
    primary: palette.textPrimary,
    secondary: palette.textSecondary,
    asking: palette.agentQuestionText,
    working: palette.agentWorking,
    idle: palette.agentDone,
    old: palette.textMuted
  }
}

function botStatus(
  bot: BotWidgetBot,
  now: number,
  t: Translate
): Pick<BotWidgetEntryBot, 'status' | 'tone'> {
  if (bot.offline || bot.state === 'unknown') {
    return { status: t('bots.list.offline', 'Offline'), tone: 'old' }
  }
  if (now - bot.seenAt > BOT_WIDGET_STALE_AFTER_MS) {
    const was = {
      needsYou: () => t('home.botWidget.neededYou', 'Needed you'),
      working: () => t('home.botWidget.wasWorking', 'Was working'),
      idle: () => t('home.botWidget.wasIdle', 'Was idle')
    }
    return { status: was[bot.state](), tone: 'old' }
  }
  switch (bot.state) {
    case 'needsYou':
      return { status: t('agents.sections.needsYou', 'Needs you'), tone: 'asking' }
    case 'working':
      return { status: t('agents.sections.working', 'Working'), tone: 'working' }
    case 'idle':
      return { status: t('agents.sections.idle', 'Idle'), tone: 'idle' }
  }
}

function midnightAfter(at: number, days: number): number {
  const day = new Date(at)
  day.setHours(24 * days, 0, 0, 0)
  return day.getTime()
}

type TimelineInput = {
  snapshot: BotWidgetSnapshot
  now: number
  intlLocale: string
  t: Translate
}

function widgetProps({ snapshot, now, intlLocale, t }: TimelineInput): BotWidgetProps {
  return {
    v: BOT_WIDGET_PROPS_VERSION,
    bots: snapshot.bots.map((bot) => ({
      ...bot,
      url: formatBotDeepLink({ botId: bot.botId }),
      ...botStatus(bot, now, t),
      updated:
        bot.seenAt > 0
          ? t('home.botWidget.updated', 'Updated {{time}}', {
              time: formatEventTime(bot.seenAt, intlLocale, now)
            })
          : ''
    })),
    empty: t('home.botWidget.empty', 'Open Orca to load your bots.'),
    palettes: { light: widgetPalette('light'), dark: widgetPalette('dark') }
  }
}

/** An entry now and at each moment its words would turn wrong with the app closed: a state goes
 *  stale, "9:14 AM" stops being today's, "Fri 9:14 AM" this week's, and "Dec 22" this year's. */
export function buildBotWidgetTimeline(
  input: TimelineInput
): { date: Date; props: BotWidgetProps }[] {
  const changes = input.snapshot.bots.flatMap(({ seenAt }) => [
    seenAt + BOT_WIDGET_STALE_AFTER_MS + 1,
    midnightAfter(seenAt, 1),
    midnightAfter(seenAt, 7),
    new Date(new Date(seenAt).getFullYear() + 1, 0, 1).getTime()
  ])
  const times = new Set([input.now, ...changes.filter((time) => time > input.now)])
  return [...times]
    .sort((left, right) => left - right)
    .map((now) => ({ date: new Date(now), props: widgetProps({ ...input, now }) }))
}
