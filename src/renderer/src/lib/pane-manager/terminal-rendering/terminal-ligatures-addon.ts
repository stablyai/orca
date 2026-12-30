// Orca's addon-ligatures manifest points at lib/addon-ligatures.js: upstream's .mjs entry imports node:diagnostics_channel.
import { LigaturesAddon } from '@xterm/addon-ligatures'
import type { Terminal } from '@xterm/xterm'
import { usesMonaspaceTextureHealing } from '#shared/terminal/appearance/terminal-ligatures'
import { extraLigaturesFor } from '@/lib/pane-manager/terminal-rendering/terminal-extra-ligatures'

type LigatureRange = [number, number]
type CharacterJoiner = (text: string) => LigatureRange[]

const LIGATURE_CACHE_CHARACTER_BUDGET = 100_000
// Bound tiny attribute-segment caches; 2K entries exceeds one visible grid without permitting tens of thousands per pane.
const LIGATURE_CACHE_ENTRY_BUDGET = 2_048

function cloneRanges(ranges: readonly LigatureRange[]): LigatureRange[] {
  return ranges.map(([start, end]) => [start, end])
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

// Monaspace borrows space between neighboring wide and narrow glyphs, including word boundaries.
const WIDE_GLYPHS = '%&@MTWmw'
const SPACE_DONORS = "17EFILS_fijltv !'(),./:;[\\]`{|}"

function isHealingPair(left: string, right: string): boolean {
  return (
    (WIDE_GLYPHS.includes(left) && SPACE_DONORS.includes(right)) ||
    (SPACE_DONORS.includes(left) && WIDE_GLYPHS.includes(right)) ||
    (right === '_' && '7FPTVY'.includes(left)) ||
    (left === '_' && '4TVY'.includes(right))
  )
}

function joinContextualRanges(
  text: string,
  operators: LigatureRange[],
  extra: string[],
  healTexture: boolean
): LigatureRange[] {
  const ranges: LigatureRange[] = []
  let operator = 0
  let run: LigatureRange | undefined
  for (let index = 0; index + 1 < text.length; index++) {
    const nextOperator = operators[operator]
    if (nextOperator?.[0] === index) {
      ranges.push(nextOperator)
      operator++
      index = nextOperator[1] - 1
      run = undefined
      continue
    }
    const limit = nextOperator?.[0] ?? text.length
    const match =
      extra.length &&
      extra.find((part) => index + part.length <= limit && text.startsWith(part, index))
    if (match && (!run || index >= run[1])) {
      ranges.push([index, index + match.length])
      index += match.length - 1
      run = undefined
      continue
    }
    if (!healTexture || index + 2 > limit || !isHealingPair(text[index], text[index + 1])) {
      continue
    }
    if (run && index < run[1]) {
      // Bound atlas entries and the span disabled when the cursor intersects a join.
      if (run[1] - run[0] < 5) {
        run[1] = index + 2
      }
    } else {
      run = [index, index + 2]
      ranges.push(run)
    }
  }
  return ranges
}

function createCachedCharacterJoiner(
  terminal: Terminal,
  joiner: CharacterJoiner,
  cache: LigatureRangeCache
): CharacterJoiner {
  const preference = extraLigaturesFor(terminal)
  let extra = preference.sequences
  let cachedFontFamily = terminal.options.fontFamily
  let healTexture = usesMonaspaceTextureHealing(cachedFontFamily)
  return (text) => {
    const fontFamily = terminal.options.fontFamily
    if (fontFamily !== cachedFontFamily || extra !== preference.sequences) {
      extra = preference.sequences
      cachedFontFamily = fontFamily
      healTexture = usesMonaspaceTextureHealing(fontFamily)
      cache.clear()
    }
    const cached = cache.get(text)
    if (cached) {
      return cached
    }
    const generationBeforeJoin = cache.generation
    const operators = joiner(text)
    const ranges =
      healTexture || extra.length
        ? joinContextualRanges(text, operators, extra, healTexture)
        : operators
    // Async font discovery may refresh during this call; do not refill a just-cleared fallback cache.
    if (cache.generation === generationBeforeJoin) {
      cache.set(text, ranges)
    }
    return ranges
  }
}

/** Cache exact rows with bounded retention: TUIs repaint unchanged rows while upstream otherwise retries every ligature at every character. */
export class TerminalLigaturesAddon extends LigaturesAddon {
  private cache: LigatureRangeCache | null = null

  clearCache(): void {
    this.cache?.clear()
  }

  override dispose(): void {
    this.cache?.clear()
    this.cache = null
    super.dispose()
  }

  override activate(terminal: Terminal): void {
    const cache = new LigatureRangeCache()
    this.cache = cache
    // Without a font family upstream never reads font files (whole-file parse per terminal OOMed renderers) and joins its common-ligature list, as before 1.4.247.
    const optionsWithoutFontFamily = new Proxy(terminal.options, {
      get(options, key) {
        return key === 'fontFamily' ? undefined : Reflect.get(options, key, options)
      }
    })
    const terminalForAddon = new Proxy(terminal, {
      get(target, property) {
        if (property === 'options') {
          return optionsWithoutFontFamily
        }
        if (property === 'registerCharacterJoiner') {
          return (joiner: CharacterJoiner): number =>
            target.registerCharacterJoiner(createCachedCharacterJoiner(target, joiner, cache))
        }
        if (property === 'refresh') {
          return (start: number, end: number): void => {
            cache.clear()
            target.refresh(start, end)
          }
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
    super.activate(terminalForAddon)
  }
}
