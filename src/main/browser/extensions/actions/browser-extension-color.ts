import type { BrowserExtensionColor } from './browser-extension-action-state'
import { BROWSER_EXTENSION_NAMED_COLORS } from './browser-extension-named-colors'

const HEX_COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const RGB_COLOR = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i

const HSL_COLOR = /^hsla?\(\s*(-?[\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*(?:,\s*([\d.]+)\s*)?\)$/i

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const l = Math.min(lightness, 100) / 100
  const chroma = (Math.min(saturation, 100) / 100) * Math.min(l, 1 - l)
  const channel = (offset: number): number => {
    const k = (((offset + hue / 30) % 12) + 12) % 12
    return clampByte(255 * (l - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return [channel(0), channel(8), channel(4)]
}

/** `rgb(., ., .)` matches the patterns but holds no numbers. */
function finiteColor(color: BrowserExtensionColor): BrowserExtensionColor | null {
  return color.every(Number.isFinite) ? color : null
}

/** Accepts a ColorArray or a named / hex / rgb() / hsl() string, as chrome.action does. */
export function parseBrowserExtensionColor(input: unknown): BrowserExtensionColor | null {
  if (Array.isArray(input)) {
    if (input.length !== 4 || !input.every((part) => typeof part === 'number')) {
      return null
    }
    const [r, g, b, a] = input.map(clampByte)
    return [r, g, b, a]
  }
  if (typeof input !== 'string') {
    return null
  }
  const text = input.trim()
  const named = BROWSER_EXTENSION_NAMED_COLORS.get(text)
  if (named !== undefined) {
    return [named >> 16, (named >> 8) & 255, named & 255, 255]
  }
  const hex = HEX_COLOR.exec(text)?.[1]
  if (hex) {
    const full =
      hex.length <= 4
        ? hex
            .split('')
            .map((digit) => digit + digit)
            .join('')
        : hex
    const parts = full.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? []
    const [r, g, b, a = 255] = parts
    return [r, g, b, a]
  }
  const rgb = RGB_COLOR.exec(text)
  if (rgb) {
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4])
    return finiteColor([
      clampByte(Number(rgb[1])),
      clampByte(Number(rgb[2])),
      clampByte(Number(rgb[3])),
      clampByte(alpha * 255)
    ])
  }
  const hsl = HSL_COLOR.exec(text)
  if (hsl) {
    const alpha = hsl[4] === undefined ? 1 : Number(hsl[4])
    return finiteColor([
      ...hslToRgb(Number(hsl[1]), Number(hsl[2]), Number(hsl[3])),
      clampByte(alpha * 255)
    ])
  }
  return null
}
