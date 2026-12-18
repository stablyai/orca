// TSP named icons (omp symbol names) → lucide; Nerd Font glyphs draw as text; `provider:<id>` draws an initials chip.
import type { LucideIcon } from 'lucide-react'
import { createElement, Fragment } from 'react'
import { cn } from '@/lib/class-names'
import { tspNerdGlyph } from './tsp-nerd-glyphs'
import { TSP_LUCIDE_SYMBOLS } from './tsp-lucide-symbols'
import { TSP_GLYPH_KEY_ICONS } from './tsp-glyph-key-icons'

const PRIVATE_USE_RE = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u
const PRIVATE_USE_CHAR_RE = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu

function ownIcon(
  icons: Readonly<Record<string, LucideIcon>>,
  name: string
): LucideIcon | undefined {
  return Object.hasOwn(icons, name) ? icons[name] : undefined
}

/** Lucide icon for a TSP symbol name; grouped names (`icon.x`, `status.x`) fall back to their last part. */
export function tspLucideIcon(name: string): LucideIcon | undefined {
  return (
    ownIcon(TSP_LUCIDE_SYMBOLS, name) ??
    ownIcon(TSP_GLYPH_KEY_ICONS, name) ??
    ownIcon(TSP_LUCIDE_SYMBOLS, name.slice(name.lastIndexOf('.') + 1))
  )
}

export function tspHasPrivateUseGlyph(text: string): boolean {
  return PRIVATE_USE_RE.test(text)
}

/** Text with Nerd Font glyphs swapped for omp's plain-text form, or dropped; for titles and labels. */
export function tspStripGlyphs(text: string): string {
  if (!PRIVATE_USE_RE.test(text)) {
    return text
  }
  return text
    .replace(PRIVATE_USE_CHAR_RE, (glyph) => tspNerdGlyph(glyph.codePointAt(0) ?? 0)?.text ?? '')
    .replace(/ {2,}/g, ' ')
    .trim()
}

/** Text whose Nerd Font glyphs draw as lucide icons, omp's plain-text form, or nothing. */
export function TspGlyphText({ text }: { text: string }): React.JSX.Element {
  const parts: React.ReactNode[] = []
  let at = 0
  for (const match of text.matchAll(PRIVATE_USE_CHAR_RE)) {
    if (match.index > at) {
      parts.push(text.slice(at, match.index))
    }
    const glyph = tspNerdGlyph(match[0].codePointAt(0) ?? 0)
    const icon = glyph ? tspLucideIcon(glyph.key) : undefined
    if (icon) {
      parts.push(
        createElement(icon, {
          key: match.index,
          'aria-hidden': true,
          className: 'inline size-[1em] shrink-0 align-[-0.125em]'
        })
      )
    } else if (glyph?.text) {
      parts.push(glyph.text)
    }
    at = match.index + match[0].length
  }
  parts.push(text.slice(at))
  return createElement(Fragment, null, ...parts)
}

function providerInitials(id: string): string {
  const words = id.split(/[-_.\s]+/).filter((word) => word.length > 0)
  const initials = words.length > 1 ? `${words[0][0]}${words[1][0]}` : (words[0] ?? '?').slice(0, 2)
  return initials.toUpperCase()
}

/** Draws a TSP icon name; null for names Orca has no icon for (the text around it still reads). */
export function TspNamedIcon({
  name,
  className
}: {
  name: string
  className?: string
}): React.JSX.Element | null {
  if (name.startsWith('provider:')) {
    const id = name.slice('provider:'.length)
    return (
      <span
        aria-hidden
        data-tsp-provider={id}
        className={cn(
          'inline-flex h-3.5 min-w-3.5 shrink-0 items-center justify-center rounded-sm bg-muted px-0.5 font-sans text-3xs font-semibold leading-none text-muted-foreground',
          className
        )}
      >
        {providerInitials(id)}
      </span>
    )
  }
  if (PRIVATE_USE_RE.test(name)) {
    return (
      <span aria-hidden className={cn('inline-flex shrink-0 items-center leading-none', className)}>
        <TspGlyphText text={name} />
      </span>
    )
  }
  const icon = tspLucideIcon(name)
  // A module-level icon looked up by name, not a component created during render.
  return icon
    ? createElement(icon, { 'aria-hidden': true, className: cn('size-3.5 shrink-0', className) })
    : null
}
