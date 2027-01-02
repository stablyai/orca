import { MESSAGE_MIN_HEIGHT } from '../../../../components/composer-input/composer-input-styles'

export const COMPOSER_MENU_MAX_HEIGHT = 300

export type ComposerMenuIntrinsicSize = {
  content: number
  chrome: number
  firstGroup: number
}

/** The room a menu needs above the field: it lies over the messages where they leave it that much,
 *  and is otherwise laid out with the composer. */
export function composerMenuRoom(
  intrinsic: ComposerMenuIntrinsicSize | null,
  viewport: number,
  composerChrome: number
): { height: number; laidOut: boolean } {
  if (!intrinsic) {
    return { height: 0, laidOut: false }
  }
  const requested = Math.min(intrinsic.content, COMPOSER_MENU_MAX_HEIGHT) + intrinsic.chrome
  const available = viewport - composerChrome - MESSAGE_MIN_HEIGHT
  const firstGroup = Math.min(requested, intrinsic.firstGroup + intrinsic.chrome)
  // When one result cannot fit beside the field, scroll the whole interaction instead.
  return available >= firstGroup
    ? { height: Math.min(requested, available), laidOut: false }
    : { height: requested, laidOut: true }
}

export function composerFieldAllowance(
  viewport: number,
  composerChrome: number,
  menuHeight: number
): number {
  return Math.max(MESSAGE_MIN_HEIGHT, Math.floor(viewport - composerChrome - menuHeight))
}
