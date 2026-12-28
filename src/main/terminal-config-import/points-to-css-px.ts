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
  const pixels = platform === 'linux' ? Math.round(((points * 96) / 72) * 100) / 100 : points
  return isValidPortableSetting(key, pixels) ? pixels : null
}
