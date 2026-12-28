import { isValidPortableSetting } from '#shared/settings/settings-file/portable-settings'

export type PointSetting = 'terminalFontSize' | 'terminalPaddingX' | 'terminalPaddingY'

export function pointsToCssPx(
  key: PointSetting,
  points: number | null,
  isMacOS: boolean
): number | null {
  if (points === null) {
    return null
  }
  // Both terminals use 72 DPI on macOS and 96 elsewhere. One decimal keeps Settings readable.
  const pixels = isMacOS ? points : Math.round(((points * 96) / 72) * 10) / 10
  return isValidPortableSetting(key, pixels) ? pixels : null
}
