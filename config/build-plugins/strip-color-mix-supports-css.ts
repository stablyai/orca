import type { Plugin } from 'vite'

const ALWAYS_SUPPORTED_SUPPORTS_PREFIXES = [
  '@supports (color:color-mix(in lab, red, red)){',
  '@supports (color: color-mix(in lab, red, red)){',
  '@supports (color:color-mix(in lab,red,red)){',
  '@supports (color:lab(0% 0 0)){',
  '@supports (background-image:linear-gradient(in lab, red, red)){'
] as const

function findMatchingBrace(css: string, openBraceIndex: number): number {
  let depth = 0
  let quote: string | null = null
  for (let i = openBraceIndex; i < css.length; i++) {
    const ch = css[i]
    if (quote !== null) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      const endComment = css.indexOf('*/', i + 2)
      if (endComment === -1) {
        return -1
      }
      i = endComment + 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

/**
 * Unwraps Tailwind v4 `@supports` blocks for CSS color features (`color-mix(in lab, ...)`,
 * `lab()`, `linear-gradient(in lab, ...)`) that Electron (Chromium 156) and modern web browsers
 * (Chrome 111+, Safari 16.2+, Firefox 113+) unconditionally support, avoiding 1,000+ redundant
 * Blink StyleEngine `StyleRuleSupports` allocations at boot.
 */
export function unwrapColorMixSupports(css: string): string {
  let current = css
  let changed = true
  while (changed) {
    changed = false
    let pos = 0
    let out = ''
    while (pos < current.length) {
      let bestIdx = -1
      let bestPrefix = ''
      for (const prefix of ALWAYS_SUPPORTED_SUPPORTS_PREFIXES) {
        const idx = current.indexOf(prefix, pos)
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
          bestIdx = idx
          bestPrefix = prefix
        }
      }
      if (bestIdx === -1) {
        out += current.slice(pos)
        break
      }
      const openBrace = bestIdx + bestPrefix.length - 1
      const closeBrace = findMatchingBrace(current, openBrace)
      if (closeBrace === -1) {
        out += current.slice(pos)
        break
      }
      out += current.slice(pos, bestIdx)
      out += current.slice(openBrace + 1, closeBrace)
      pos = closeBrace + 1
      changed = true
    }
    current = out
  }
  return current
}

export function createStripColorMixSupportsCssPlugin(): Plugin {
  return {
    name: 'orca-strip-color-mix-supports-css',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, output] of Object.entries(bundle)) {
        if (
          output.type === 'asset' &&
          fileName.endsWith('.css') &&
          typeof output.source === 'string'
        ) {
          output.source = unwrapColorMixSupports(output.source)
        }
      }
    }
  }
}
