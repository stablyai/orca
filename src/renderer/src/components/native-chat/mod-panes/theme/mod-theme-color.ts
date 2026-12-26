import { browserColorProbe } from '../../../../../../shared/color/browser-color-probe'
import { contrastRatio, over, type Rgba } from '../../../../../../shared/color/rgba-contrast'
import type { ModThemePalette } from './mod-theme-palette'

const RAW = /^(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/+-]{1,64}\))$/i

/** A theme's color, raw or by name; null for anything else. */
export function readModThemeColor(value: unknown, palette: ModThemePalette): Rgba | null {
  if (typeof value !== 'string') {
    return null
  }
  if (value === 'transparent') {
    return [0, 0, 0, 0]
  }
  return RAW.test(value) ? browserColorProbe(value) : palette.colorOf(value)
}

export function modThemeCss([r, g, b, a]: Rgba): string {
  const channel = (value: number): number => Math.round(Math.min(255, Math.max(0, value)))
  return `rgb(${channel(r)} ${channel(g)} ${channel(b)} / ${Math.round(a * 1000) / 1000})`
}

/** The least contrast `ink` has on any of the grounds, each laid on what is behind it. */
export function leastContrast(ink: Rgba, grounds: readonly Rgba[], behind: Rgba): number {
  return Math.min(
    ...grounds.map((ground) => {
      const solid = over(ground, behind)
      return contrastRatio(over(ink, solid), solid)
    })
  )
}
