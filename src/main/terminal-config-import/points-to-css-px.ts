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
  // Both terminals use 72 DPI on macOS and 96 elsewhere. Electron handles display scaling.
  const pixels = isMacOS ? points : (points * 96) / 72
  return isValidPortableSetting(key, pixels) ? pixels : null
}
