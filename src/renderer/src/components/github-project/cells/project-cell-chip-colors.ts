import type React from 'react'

export function colorHex(color: string): string {
  if (typeof color !== 'string' || !color) {
    return 'inherit'
  }
  if (color.startsWith('#')) {
    return color
  }
  return /^[0-9a-fA-F]{6}$/.test(color) ? `#${color}` : color
}

const SINGLE_SELECT_HEX: Record<string, string> = {
  GRAY: '#8b949e',
  RED: '#f85149',
  ORANGE: '#db6d28',
  YELLOW: '#d29922',
  GREEN: '#3fb950',
  BLUE: '#58a6ff',
  PURPLE: '#bc8cff',
  PINK: '#db61a2'
}

type ChipColors = {
  bg: string
  fgLight: string
  fgDark: string
  border: string
}

export function chipStyle(colors: ChipColors): React.CSSProperties {
  return {
    '--github-project-chip-fg-light': colors.fgLight,
    '--github-project-chip-fg-dark': colors.fgDark,
    backgroundColor: colors.bg,
    boxShadow: `inset 0 0 0 1px ${colors.border}`
  } as React.CSSProperties
}

export function singleSelectChipColors(color: string): ChipColors {
  if (!color) {
    return labelChipColors('')
  }
  return labelChipColors(SINGLE_SELECT_HEX[color.toUpperCase()] ?? color)
}

export function labelChipColors(color: string): ChipColors {
  const fallback = {
    bg: 'rgba(125,125,125,0.18)',
    fgLight: '#4b5563',
    fgDark: '#e6edf3',
    border: 'rgba(125,125,125,0.36)'
  }
  if (typeof color !== 'string' || !color) {
    return fallback
  }
  const hex = color.startsWith('#') ? color.slice(1) : color
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
    return fallback
  }
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const [h, s, l] = rgbToHsl(r, g, b)
  // Keep achromatic/near-neutral labels (e.g. #ffffff, #ededed, #000000) legible instead of shifting to red or vanishing.
  const isNeutral = s < 0.05
  if (isNeutral && (l > 0.85 || l < 0.15)) {
    return fallback
  }
  const fgLightSat = isNeutral ? s : Math.max(s, 0.45)
  return {
    bg: `rgba(${r}, ${g}, ${b}, 0.18)`,
    border: `rgba(${r}, ${g}, ${b}, 0.3)`,
    fgLight: hslToCss(h, fgLightSat, lightForegroundLightness(h, fgLightSat, r, g, b)),
    fgDark: hslToCss(h, isNeutral ? s : Math.max(s, 0.5), 0.85)
  }
}

function srgbLinear(channel: number): number {
  const norm = channel / 255
  return norm <= 0.03928 ? norm / 12.92 : ((norm + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbLinear(r) + 0.7152 * srgbLinear(g) + 0.0722 * srgbLinear(b)
}

function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relativeLuminance(fg[0], fg[1], fg[2])
  const l2 = relativeLuminance(bg[0], bg[1], bg[2])
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let rn = 0
  let gn = 0
  let bn = 0
  if (h < 60) {
    ;[rn, gn, bn] = [c, x, 0]
  } else if (h < 120) {
    ;[rn, gn, bn] = [x, c, 0]
  } else if (h < 180) {
    ;[rn, gn, bn] = [0, c, x]
  } else if (h < 240) {
    ;[rn, gn, bn] = [0, x, c]
  } else if (h < 300) {
    ;[rn, gn, bn] = [x, 0, c]
  } else {
    ;[rn, gn, bn] = [c, 0, x]
  }
  return [Math.round((rn + m) * 255), Math.round((gn + m) * 255), Math.round((bn + m) * 255)]
}

/** Darken light-mode chip text until the serialized HSL clears 4.5:1 contrast over the 18%-tinted white surface. */
function lightForegroundLightness(h: number, s: number, r: number, g: number, b: number): number {
  const bg: [number, number, number] = [
    Math.round(r * 0.18 + 255 * 0.82),
    Math.round(g * 0.18 + 255 * 0.82),
    Math.round(b * 0.18 + 255 * 0.82)
  ]
  const cssHue = Number(h.toFixed(0)) % 360
  const cssSat = Number((s * 100).toFixed(0)) / 100
  let lPct = 32
  while (lPct > 12 && contrastRatio(hslToRgb(cssHue, cssSat, lPct / 100), bg) < 4.5) {
    lPct = Math.max(12, lPct - 2)
  }
  return lPct / 100
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255]
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) {
    return [0, 0, l]
  }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === rn) {
    h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
  } else if (max === gn) {
    h = ((bn - rn) / d + 2) * 60
  } else {
    h = ((rn - gn) / d + 4) * 60
  }
  return [h, s, l]
}

function hslToCss(h: number, s: number, l: number): string {
  return `hsl(${h.toFixed(0)} ${(s * 100).toFixed(0)}% ${(l * 100).toFixed(0)}%)`
}
