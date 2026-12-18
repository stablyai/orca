// Upstream @xterm/addon-ligatures's module entry imports node:diagnostics_channel; config/patches and the Vite alias pin it to lib/addon-ligatures.js.
import { LigaturesAddon } from '@xterm/addon-ligatures'
import type { Terminal } from '@xterm/xterm'

import { subscribeFontLigatures } from './terminal-font-ligatures'

type LigatureRange = [number, number]
type CharacterJoiner = (text: string) => LigatureRange[]

const LIGATURE_CACHE_CHARACTER_BUDGET = 100_000
// Bound tiny attribute-segment caches; 2K entries exceeds one visible grid without permitting tens of thousands per pane.
const LIGATURE_CACHE_ENTRY_BUDGET = 2_048

function cloneRanges(ranges: readonly LigatureRange[]): LigatureRange[] {
  return ranges.map(([start, end]) => [start, end])
}

/** Font GSUB ranges are code-point indices; xterm joiners consume UTF-16 offsets. */
function codePointRangesToUtf16(text: string, ranges: readonly LigatureRange[]): LigatureRange[] {
  if (!/[\uD800-\uDFFF]/.test(text)) {
    return cloneRanges(ranges)
  }
  const utf16AtCodePoint: number[] = [0]
  for (let i = 0; i < text.length;) {
    i += text.codePointAt(i)! > 0xffff ? 2 : 1
    utf16AtCodePoint.push(i)
  }
  return ranges.map(([start, end]) => [
    utf16AtCodePoint[start] ?? text.length,
    utf16AtCodePoint[end] ?? text.length
  ])
}

class LigatureRangeCache {
  private readonly entries = new Map<string, { ranges: LigatureRange[]; size: number }>()
  private cachedCharacters = 0
  generation = 0

  get(text: string): LigatureRange[] | undefined {
    const entry = this.entries.get(text)
    if (!entry) {
      return undefined
    }
    this.entries.delete(text)
    this.entries.set(text, entry)
    // xterm mutates/merges joiner ranges; never expose cached tuples directly.
    return cloneRanges(entry.ranges)
  }

  set(text: string, ranges: readonly LigatureRange[]): void {
    if (text.length > LIGATURE_CACHE_CHARACTER_BUDGET) {
      return
    }
    const previous = this.entries.get(text)
    if (previous) {
      this.cachedCharacters -= previous.size
      this.entries.delete(text)
    }
    const entry = { ranges: cloneRanges(ranges), size: text.length }
    this.entries.set(text, entry)
    this.cachedCharacters += entry.size
    while (
      this.cachedCharacters > LIGATURE_CACHE_CHARACTER_BUDGET ||
      this.entries.size > LIGATURE_CACHE_ENTRY_BUDGET
    ) {
      const oldest = this.entries.entries().next().value as
        | [string, { ranges: LigatureRange[]; size: number }]
        | undefined
      if (!oldest) {
        break
      }
      this.entries.delete(oldest[0])
      this.cachedCharacters -= oldest[1].size
    }
  }

  clear(): void {
    this.entries.clear()
    this.cachedCharacters = 0
    this.generation++
  }
}

function createCachedCharacterJoiner(
  terminal: Terminal,
  joiner: CharacterJoiner,
  cache: LigatureRangeCache
): CharacterJoiner {
  let cachedFontFamily = terminal.options.fontFamily
  return (text) => {
    const fontFamily = terminal.options.fontFamily
    if (fontFamily !== cachedFontFamily) {
      cachedFontFamily = fontFamily
      cache.clear()
    }
    const cached = cache.get(text)
    if (cached) {
      return cached
    }
    const generationBeforeJoin = cache.generation
    const ranges = joiner(text)
    // Async font discovery may refresh during this call; do not refill a just-cleared fallback cache.
    if (cache.generation === generationBeforeJoin) {
      cache.set(text, ranges)
    }
    return ranges
  }
}

export type TerminalLigaturesAddonOptions = {
  /** Pass terminal.options.fontFamily to the addon so it can parse the font's own ligature rules. */
  useFontGsub?: boolean
}

function createCachedTerminalProxy(
  terminal: Terminal,
  cache: LigatureRangeCache,
  join: (fallback: CharacterJoiner) => CharacterJoiner
): Terminal {
  // Upstream should only supply the fallback joiner. We own the shared font lifetime.
  const optionsForAddon = new Proxy(terminal.options, {
    get(options, key) {
      return key === 'fontFamily' ? undefined : Reflect.get(options, key, options)
    }
  })
  return new Proxy(terminal, {
    get(target, property) {
      if (property === 'options') {
        return optionsForAddon
      }
      if (property === 'registerCharacterJoiner') {
        return (joiner: CharacterJoiner): number =>
          target.registerCharacterJoiner(createCachedCharacterJoiner(target, join(joiner), cache))
      }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

/** Cache exact rows with bounded retention: TUIs repaint unchanged rows while upstream otherwise retries every ligature at every character. */
export class TerminalLigaturesAddon extends LigaturesAddon {
  private cache: LigatureRangeCache | null = null
  private unsubscribe?: () => void
  private readonly useFontGsub: boolean

  constructor(options?: TerminalLigaturesAddonOptions) {
    super()
    this.useFontGsub = options?.useFontGsub ?? false
  }

  clearCache(): void {
    this.cache?.clear()
  }

  override dispose(): void {
    this.cache?.clear()
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.cache = null
    super.dispose()
  }

  override activate(terminal: Terminal): void {
    const cache = new LigatureRangeCache()
    this.cache = cache
    const terminalForAddon = createCachedTerminalProxy(terminal, cache, (fallback) => {
      if (!this.useFontGsub) {
        return fallback
      }
      let family: string | undefined
      let subscription: symbol | undefined
      let fromFont: CharacterJoiner | undefined
      return (text) => {
        if (family !== terminal.options.fontFamily) {
          this.unsubscribe?.()
          this.unsubscribe = undefined
          subscription = undefined
          fromFont = undefined
          family = terminal.options.fontFamily
          if (family) {
            const current = Symbol()
            subscription = current
            this.unsubscribe = subscribeFontLigatures(family, (font) => {
              if (this.cache !== cache || subscription !== current) {
                return
              }
              fromFont = (value) => codePointRangesToUtf16(value, font.findLigatureRanges(value))
              cache.clear()
              terminal.refresh(0, terminal.rows - 1)
            })
          }
        }
        return (fromFont ?? fallback)(text)
      }
    })
    super.activate(terminalForAddon)
  }
}
