import { isValidPortableSetting } from '#shared/settings/settings-file/portable-settings'

export type PointSetting = 'terminalFontSize' | 'terminalPaddingX' | 'terminalPaddingY'

export function pointsToCssPx(
  key: PointSetting,
  points: number | null,
  platform: NodeJS.Platform
): number | null {
  if (points === null) {
    return null
  }
  // Ghostty and Kitty size points at 96 DPI on Linux and 72 DPI on macOS.
  const pixels = platform === 'linux' ? Math.round(((points * 96) / 72) * 10) / 10 : points
  return isValidPortableSetting(key, pixels) ? pixels : null
}
