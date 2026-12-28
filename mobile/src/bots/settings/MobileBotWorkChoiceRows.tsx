// How the bot works, in the desktop's words: it follows its computer's default until switched here.
import { Pressable, Text, View } from 'react-native'
import type { BotWorkChoicesEdit } from '../../../../src/shared/bots/settings/bot-work-choices'
import {
  BOT_WORK_SWITCHES,
  listedBotWorkChoices
} from '../../../../src/shared/bots/settings/bot-work-switches'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { ListRow } from '../../components/list/ListGroup'
import { type } from '../../theme/mobile-theme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { SheetBot } from '../core/bot-sheet-operations'

/** One row per choice; none for a host whose Orca doesn't keep them. */
export function useBotWorkChoiceRows(
  bot: SheetBot,
  locked: boolean,
  save: (updates: BotWorkChoicesEdit) => void
) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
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
      <ListRow
        key={key}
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
    )
  })
}
