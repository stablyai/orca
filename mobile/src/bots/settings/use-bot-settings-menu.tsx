import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useFocusEffect } from 'expo-router'
import { Settings } from 'lucide-react-native'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import { useStillShown } from '../../home/use-still-shown'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** A long-pressed bot as its list has it now: its name, and what opens its settings. */
export type BotSettingsMenuTarget = { title: string; open: () => void }

/** A bot row's long press: its name over one Settings row, as a group row's menu. One per list or
 *  screen, never per row. `resolve` finds the pressed bot among the rows as they are now, so a bot
 *  that goes, or a computer that drops, closes the menu, never opening another bot's settings. Its
 *  screen covered or left closes it too, and a Settings picked as it slides away opens nothing. */
export function useBotSettingsMenu<T>(resolve: (pressed: T) => BotSettingsMenuTarget | undefined): {
  show: (pressed: T) => void
  sheet: ReactNode
} {
  const t = useMobileTranslation()
  const stillShown = useStillShown()
  const [pressed, setPressed] = useState<{ value: T; shown: () => boolean } | null>(null)
  const target = pressed ? resolve(pressed.value) : undefined
  if (pressed && !target) {
    setPressed(null)
  }
  // The name stays on the sheet as it slides away, until the next bot's replaces it.
  const [title, setTitle] = useState<string>()
  if (target && target.title !== title) {
    setTitle(target.title)
  }
  // The sheet is a native modal: it would stay over the screen that covers this one.
  useFocusEffect(useCallback(() => () => setPressed(null), []))
  // Stable, so memoized rows that hold it don't redraw with the list.
  const show = useCallback((value: T) => setPressed({ value, shown: stillShown() }), [stillShown])
  const latest = useRef(resolve)
  useLayoutEffect(() => {
    latest.current = resolve
  })
  const sheet = (
    <ActionSheetModal
      visible={target !== undefined}
      title={target?.title ?? title}
      onClose={() => setPressed(null)}
      actions={[
        {
          label: t('bots.sheet.settings', 'Settings'),
          icon: Settings,
          // Settings open on another screen, so they wait for this sheet's native modal to unmount.
          closeBeforePress: true,
          // Found again as it runs: the bot may have gone, or its screen been left, while the sheet
          // slid away.
          onPress: () => {
            if (pressed?.shown()) {
              latest.current(pressed.value)?.open()
            }
          }
        }
      ]}
    />
  )
  return { show, sheet }
}
