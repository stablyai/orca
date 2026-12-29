import { Features, transform } from 'lightningcss'
import type { Declaration, Rule, StyleRule, SupportsCondition } from 'lightningcss'
import type { Plugin } from 'vite'

// Tailwind v4's progressive-enhancement probes; its browser floor (Chrome 111, Safari 16.4, Firefox 128) passes all of them.
const ALWAYS_SUPPORTED_CONDITIONS = new Set([
  'color:color-mix(in lab, red, red)',
  'background-image:linear-gradient(in lab, red, red)',
  'color:lab(0% 0 0)'
])
// Mirror @tailwindcss/node's optimize pass so normalizing its output changes nothing else.
const TAILWIND_OPTIMIZE_OPTIONS = {
  targets: {
    safari: (16 << 16) | (4 << 8),
    ios_saf: (16 << 16) | (4 << 8),
    firefox: 128 << 16,
    chrome: 111 << 16
  },
  include: Features.Nesting | Features.MediaQueries,
  exclude: Features.LogicalProperties | Features.DirSelector | Features.LightDark
}
const SUPPORTS_MARKER_RE = /@supports\s*\(\s*(?:color|background-image)\s*:/
const PLAIN_CSS_ID_RE = /\.css$/

type Edit = { start: number; end: number }
type Location = { line: number; column: number }

function isAlwaysSupported(condition: SupportsCondition): boolean {
  if (condition.type !== 'declaration' || condition.propertyId.property === 'custom') {
    return false
  }
  if ('vendorPrefix' in condition.propertyId && condition.propertyId.vendorPrefix.length > 0) {
    return false
  }
  return ALWAYS_SUPPORTED_CONDITIONS.has(`${condition.propertyId.property}:${condition.value}`)
}

function declarationKey(declaration: Declaration): string {
  if (declaration.property === 'custom') {
    return `custom:${declaration.value.name}`
  }
  if (declaration.property === 'unparsed') {
    const { property, ...rest } = declaration.value.propertyId
    return `${property}:${JSON.stringify(rest)}`
  }
  const prefix = 'vendorPrefix' in declaration ? { vendorPrefix: declaration.vendorPrefix } : {}
  return `${declaration.property}:${JSON.stringify(prefix)}`
}

function keysOf(declarations: Declaration[] | undefined): string[] {
  return (declarations ?? []).map(declarationKey)
}

// Same selectors, later in the same block: every fallback declaration loses the cascade to `next`.
function isFullyOverridden(previous: Rule | undefined, next: Rule | undefined): boolean {
  if (previous?.type !== 'style' || next?.type !== 'style') {
    return false
  }
  const prev: StyleRule = previous.value
  if ((prev.rules?.length ?? 0) > 0) {
    return false
  }
  if (JSON.stringify(prev.selectors) !== JSON.stringify(next.value.selectors)) {
    return false
  }
  const nextImportant = new Set(keysOf(next.value.declarations?.importantDeclarations))
  const nextAny = new Set([...keysOf(next.value.declarations?.declarations), ...nextImportant])
  return (
    keysOf(prev.declarations?.declarations).every((key) => nextAny.has(key)) &&
    keysOf(prev.declarations?.importantDeclarations).every((key) => nextImportant.has(key))
  )
}

function ruleValue(rule: Rule): object | undefined {
  const value: unknown = 'value' in rule ? rule.value : undefined
  return value && typeof value === 'object' ? value : undefined
}

function ruleStart(rule: Rule, toOffset: (loc: Location) => number): number | undefined {
  const value = ruleValue(rule)
  const loc: unknown = value && 'loc' in value ? value.loc : undefined
  if (!loc || typeof loc !== 'object' || !('line' in loc) || !('column' in loc)) {
    return undefined
  }
  const { line, column } = loc
  return typeof line === 'number' && typeof column === 'number'
    ? toOffset({ line, column })
    : undefined
}

function childRules(rule: Rule): Rule[] {
  const value = ruleValue(rule)
  return value && 'rules' in value && Array.isArray(value.rules) ? value.rules : []
}

function collectEdits(
  css: string,
  rules: Rule[],
  containerEnd: number,
  toOffset: (loc: Location) => number,
  edits: Edit[]
): void {
  const starts: number[] = []
  for (const rule of rules) {
    const start = ruleStart(rule, toOffset)
    if (start === undefined) {
      return
    }
    starts.push(start)
  }
  rules.forEach((rule, index) => {
    const start = starts[index]
    const spanEnd = index + 1 < rules.length ? starts[index + 1] : containerEnd
    const children = childRules(rule)
    const close = css.lastIndexOf('}', spanEnd - 1)
    if (children.length > 0 && close > start) {
      collectEdits(css, children, close, toOffset, edits)
    }
    if (rule.type !== 'supports' || !isAlwaysSupported(rule.value.condition)) {
      return
    }
    const open = css.indexOf('{', start)
    if (!css.startsWith('@supports', start) || open === -1 || open >= close) {
      return
    }
    edits.push({ start, end: open + 1 }, { start: close, end: close + 1 })
    if (index > 0 && isFullyOverridden(rules[index - 1], rule.value.rules[0])) {
      edits.push({ start: starts[index - 1], end: start })
    }
  })
}

/** Unwraps always-true `@supports` blocks and drops fallback rules they fully override. */
export function unwrapSupportedCssFallbacks(css: string, filename = 'input.css'): string {
  if (!SUPPORTS_MARKER_RE.test(css)) {
    return css
  }
  // Minified Lightning CSS output has no comments or stray braces between rules, so rule spans are exact.
  const minified = transform({
    ...TAILWIND_OPTIMIZE_OPTIONS,
    filename,
    code: Buffer.from(css),
    minify: true
  }).code.toString()
  const lineStarts = [0]
  for (let i = minified.indexOf('\n'); i >= 0; i = minified.indexOf('\n', i + 1)) {
    lineStarts.push(i + 1)
  }
  // Lightning CSS lines are 0-based; columns are 1-based UTF-16 offsets, matching JS string indices.
  const toOffset = (loc: Location): number => lineStarts[loc.line] + loc.column - 1
  const edits: Edit[] = []
  transform({
    filename,
    code: Buffer.from(minified),
    visitor: {
      StyleSheet(stylesheet) {
        collectEdits(minified, stylesheet.rules, minified.length, toOffset, edits)
      }
    }
  })
  edits.sort((a, b) => a.start - b.start)
  const parts: string[] = []
  let cursor = 0
  for (const edit of edits) {
    parts.push(minified.slice(cursor, edit.start))
    cursor = edit.end
  }
  parts.push(minified.slice(cursor))
  return parts.join('')
}

export function createRendererCssSupportedFallbacksPlugin(): Plugin {
  return {
    name: 'orca-renderer-css-supported-fallbacks',
    apply: 'build',
    transform: {
      filter: { id: PLAIN_CSS_ID_RE },
      handler(code, id) {
        if (!PLAIN_CSS_ID_RE.test(id) || !SUPPORTS_MARKER_RE.test(code)) {
          return null
        }
        // Empty mappings mark rewritten CSS so sourcemaps never carry stale pre-transform line offsets.
        return { code: unwrapSupportedCssFallbacks(code, id), map: { mappings: '' } }
      }
    }
  }
}
