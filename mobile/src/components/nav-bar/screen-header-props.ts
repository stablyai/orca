import type { RefObject } from 'react'
import type { SearchBarCommands } from 'react-native-screens'
import type { AppIcon } from '../icons/app-icon-types'
import type { MenuItem } from '../menu/native-menu-items'

/** A header button, or a button that opens a menu. */
export type ScreenHeaderAction =
  | {
      id: string
      icon: AppIcon
      label: string
      onPress: () => void
      disabled?: boolean
      /** A count on the icon, e.g. items that need you; none at 0. */
      badge?: number
      /** Colours the icon with a state, e.g. a PR's open, merged or closed colour. */
      tint?: string
      testID?: string
    }
  | {
      id: string
      icon: AppIcon
      label: string
      /** Groups become the menu's sections. */
      menu: readonly (readonly MenuItem[])[]
      /** A count on the icon, e.g. filters that differ from the defaults; native header only. */
      badge?: number
      testID?: string
    }

export type ScreenHeaderProps = {
  title: string
  /** Where the drawn bar's Back goes; native headers pop the stack themselves. */
  onBack?: () => void
  /** At most two; anything more belongs in a menu. */
  actions?: readonly ScreenHeaderAction[]
  /** A top-level screen's large title, which shrinks into the bar on scroll (iOS). */
  largeTitle?: boolean
  /** One line under the title, with an optional status dot. */
  subtitle?: ScreenHeaderSubtitle
  /** Makes the title a button, e.g. one that opens the item's details. */
  onTitlePress?: () => void
  /** What a screen reader says for a pressable title, when its text alone does not say what it does. */
  titleAccessibilityLabel?: string
  /** The native header's search field; web screens draw their own. */
  search?: ScreenHeaderSearch
}

export type ScreenHeaderSearch = {
  placeholder: string
  onChangeText: (text: string) => void
  /** Clears the field when the screen resets the query itself. */
  ref?: RefObject<SearchBarCommands | null>
}

export type ScreenHeaderSubtitle = { text: string; dotColor?: string }

export function isMenuAction(
  action: ScreenHeaderAction
): action is Extract<ScreenHeaderAction, { menu: unknown }> {
  return 'menu' in action
}

export const NO_ACTIONS: readonly ScreenHeaderAction[] = []
