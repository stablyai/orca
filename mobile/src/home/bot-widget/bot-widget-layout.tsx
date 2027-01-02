import { Circle, HStack, Link, Spacer, Text, VStack } from '@expo/ui/swift-ui'
import {
  accessibilityElement,
  containerBackground,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  widgetURL
} from '@expo/ui/swift-ui/modifiers'
import { createWidget, type WidgetEnvironment } from 'expo-widgets'
import type {
  BotWidgetConfiguration,
  BotWidgetEntryBot,
  BotWidgetProps
} from './bot-widget-timeline'

// 'widget' turns this into a string the extension evaluates: it sees only @expo/ui and its arguments.
function BotWidgetLayout(
  props: BotWidgetProps | undefined,
  environment: WidgetEnvironment<BotWidgetConfiguration>
) {
  'widget'
  // English only: before the app's first write there is no translated copy to show.
  const UNLOADED = 'Open Orca to load your bots.'
  const fill = frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: 'topLeading' })
  const bots = props?.v === 1 ? props.bots : []
  const palette = props?.palettes?.[environment.colorScheme === 'light' ? 'light' : 'dark']
  if (!props || !palette || bots.length === 0) {
    return (
      <VStack
        alignment="leading"
        modifiers={[
          palette
            ? containerBackground(palette.background, 'widget')
            : containerBackground({ type: 'material', material: 'regular' }, 'widget'),
          fill
        ]}
      >
        <Text modifiers={[font({ textStyle: 'subheadline' })]}>{props?.empty ?? UNLOADED}</Text>
      </VStack>
    )
  }

  const background = containerBackground(palette.background, 'widget')
  const { bot1, bot2, bot3, bot4 } = environment.configuration ?? {}
  const picks = [bot1, bot2, bot3, bot4]
  // Bots arrive in order, needs you first, and picks keep it. Picks that are all gone read as none.
  const picked = bots.filter((bot) => picks.includes(bot.pick))
  const small = environment.widgetFamily === 'systemSmall'
  const shown = (picked.length > 0 ? picked : bots).slice(0, small ? 1 : 4)

  const text = (
    value: string,
    color: string,
    style: 'headline' | 'footnote' | 'caption2',
    lines = 1
  ) => (
    <Text modifiers={[font({ textStyle: style }), foregroundStyle(color), lineLimit(lines)]}>
      {value}
    </Text>
  )
  const status = (bot: BotWidgetEntryBot) => (
    <HStack spacing={5}>
      <Circle modifiers={[foregroundStyle(palette[bot.tone]), frame({ width: 7, height: 7 })]} />
      {text(bot.status, palette[bot.tone], 'footnote')}
    </HStack>
  )

  if (small) {
    const bot = shown[0]
    return (
      <VStack alignment="leading" spacing={6} modifiers={[background, widgetURL(bot.url), fill]}>
        {status(bot)}
        {text(bot.name, palette.primary, 'headline', 3)}
        <Spacer minLength={0} />
        {text(bot.updated, palette.secondary, 'caption2')}
      </VStack>
    )
  }

  // One time for the rows: the oldest answer among them, leaving out computers already shown offline.
  const answered = shown.filter((bot) => !bot.offline && bot.seenAt > 0)
  const known = answered.length > 0 ? answered : shown.filter((bot) => bot.seenAt > 0)
  const oldest = known.reduce((a, b) => (b.seenAt < a.seenAt ? b : a), known[0])
  return (
    <VStack alignment="leading" spacing={6} modifiers={[background, fill]}>
      {shown.map((bot) => (
        <Link key={bot.key} destination={bot.url}>
          <HStack spacing={8} modifiers={[accessibilityElement('combine')]}>
            {text(bot.name, palette.primary, 'footnote')}
            <Spacer minLength={8} />
            {status(bot)}
          </HStack>
        </Link>
      ))}
      <Spacer minLength={0} />
      {text(oldest?.updated ?? '', palette.secondary, 'caption2')}
    </VStack>
  )
}

export const botWidget = createWidget<BotWidgetProps, BotWidgetConfiguration>(
  'OrcaBots',
  BotWidgetLayout
)
