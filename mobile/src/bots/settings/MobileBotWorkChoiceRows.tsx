// How the bot works, in the desktop's words: it follows its computer's default until switched here.
import { useContext, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View, type ViewInstance } from 'react-native'
import type { BotWorkTopic } from '../../../../src/shared/bots/settings/bot-work-intro'
import type { BotWorkChoicesEdit } from '../../../../src/shared/bots/settings/bot-work-choices'
import {
  BOT_WORK_SWITCHES,
  listedBotWorkChoices
} from '../../../../src/shared/bots/settings/bot-work-switches'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { ListRow } from '../../components/list/ListGroup'
import { SheetPageScrollContext } from '../../components/nav-bar/sheet-page-scroll'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { SheetBot } from '../core/bot-sheet-operations'

/** One row per choice; none for a host whose Orca doesn't keep them. */
export function useBotWorkChoiceRows(
  bot: SheetBot,
  locked: boolean,
  save: (updates: BotWorkChoicesEdit) => void,
  /** The row a link named, lit for a moment. */
  link?: BotWorkTopic
) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [lit, setLit] = useState(link)
  useEffect(() => {
    const timer = setTimeout(() => setLit(undefined), 3_000)
    return () => clearTimeout(timer)
  }, [])
  const scroll = useContext(SheetPageScrollContext)
  const linkRow = useRef<ViewInstance>(null)
  const shown = useRef(false)
  // A link opens the list at its top, so the first layout tells how far down its row is.
  const showLinkRow = () => {
    if (shown.current) {
      return
    }
    shown.current = true
    linkRow.current?.measureInWindow((_x, y, _width, height) => {
      scroll?.current?.measureInWindow((_left, top, _across, view) => {
        const below = y + height - (top + view)
        if (below > 0) {
          scroll.current?.scrollTo({ y: below + spacing.lg, animated: false })
        }
      })
    })
  }
  const choices = listedBotWorkChoices(bot)
  if (!choices) {
    return []
  }
  const titles = {
    codeWork: t('bots.settings.useWorkers', 'Use worker agents'),
    questions: t('bots.settings.trackTasks', 'Track tasks and questions')
  }
  const onlyFor = t('bots.settings.onlyForBot', 'Only for {{name}}', { name: bot.name })
  const reset = t('bots.settings.resetToDefault', 'Reset to default')
  return BOT_WORK_SWITCHES.map(({ key, isOn, edit }) => {
    const own = bot[key] !== undefined
    return (
      <View
        key={key}
        ref={link === key ? linkRow : undefined}
        onLayout={link === key ? showLinkRow : undefined}
        style={lit === key && { backgroundColor: colors.translucentFill }}
      >
        <ListRow
          title={titles[key]}
          value={own ? undefined : t('bots.settings.default', 'Default')}
          wrapTitle
          detail={
            // Its own control on a line that wraps, so a long name or large text never hides it.
            own ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                <Text style={[type.rowSubtitle, { color: colors.textSecondary }]}>
                  {`${onlyFor} · `}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${titles[key]}: ${reset}`}
                  disabled={locked}
                  hitSlop={8}
                  onPress={() => save(edit(null))}
                  style={({ pressed }) => pressed && pressedStyle}
                >
                  <Text
                    style={[
                      type.rowSubtitle,
                      { color: colors.textPrimary, textDecorationLine: 'underline' }
                    ]}
                  >
                    {reset}
                  </Text>
                </Pressable>
              </View>
            ) : undefined
          }
          accessory={
            <MobileSwitch
              value={isOn(choices)}
              onValueChange={(on) => save(edit(on))}
              disabled={locked}
              accessibilityLabel={titles[key]}
            />
          }
        />
      </View>
    )
  })
}
