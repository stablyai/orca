import type { PhrasingContent } from 'mdast'
import type MarkdownIt from 'markdown-it'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../src/shared/text/prose-url-boundary'

type Linkify = MarkdownIt['linkify']
type Link = NonNullable<ReturnType<Linkify['matchAtStart']>>

const MAX_URL_MARKERS = 64

function trimWebLink(link: Link): Link | null {
  const { raw } = link
  if (!/^(?:https?:\/\/|www\.)/i.test(raw)) {
    return link
  }
  let end = raw.length
  while (end && '?!.,:*_~'.includes(raw[end - 1])) {
    // Long punctuation runs would leave thousands of emphasis tokens for markdown-it to parse.
    if (raw.length - end === MAX_URL_MARKERS) {
      return link
    }
    end--
  }
  if (end === raw.length) {
    return link
  }
  // Keep dunder names whole even when an earlier underscore could close emphasis here.
  if (
    raw.startsWith('__', end) &&
    /\W__[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*$/u.test(raw.slice(0, end))
  ) {
    end += 2
  }
  const removed = raw.length - end
  if (!removed) {
    return link
  }
  if (end <= link.schema.length + 2) {
    return null
  }
  // linkify-it allocates a fresh match for each URL.
  link.lastIndex -= removed
  link.raw = raw.slice(0, end)
  link.text = link.text.slice(0, -removed)
  link.url = link.url.slice(0, -removed)
  return link
}

// markdown-it leaves empty text between nested emphasis markers.
export function bordersUrl(
  tokens: readonly Token[],
  index: number,
  step: -1 | 1,
  marker?: '_' | '*~'
): boolean {
  for (let n = 0; n < MAX_URL_MARKERS; n++, index += step) {
    const token = tokens[index]
    if (!token || token.markup === 'linkify') {
      return token?.markup === 'linkify'
    }
    if (token.type === 'text' && !token.content) {
      continue
    }
    const kind = token.markup[0]
    marker ??= kind === '_' ? '_' : '*~'
    if (token.nesting !== step || !kind || !marker.includes(kind)) {
      return false
    }
  }
  return false
}

// Once Markdown has paired emphasis, leftover underscores belong to the URL.
export function keepUrlSuffix(
  tokens: readonly Token[],
  end: number,
  previous: PhrasingContent | undefined,
  text: string
): string {
  if (
    text[0] !== '_' ||
    !previous ||
    previous.type === 'text' ||
    !bordersUrl(tokens, end - 1, -1, '_')
  ) {
    return text
  }
  let link: PhrasingContent | undefined = previous
  while (link?.type === 'emphasis' || link?.type === 'strong') {
    link = link.children.at(-1)
  }
  if (link?.type !== 'link' || !/^https?:\/\//i.test(link.url)) {
    return text
  }
  const label = link.children[0]
  if (label?.type !== 'text') {
    return text
  }
  const suffix = /^_+/.exec(text)![0]
  link.url += suffix
  label.value += suffix
  return text.slice(suffix.length)
}

const WWW_NAME = /[./#=&-]__[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*__/gu

// Scheme-less links are recognized after emphasis. Index literal dunder names once per paragraph.
function wwwNames(linkify: Linkify, source: string): Map<number, string> {
  const names = new Map<number, string>()
  if (!/www\./i.test(source) || source.search(WWW_NAME) < 0) {
    return names
  }
  // Hide leading emphasis from linkify while preserving its source offsets.
  const text = source.replace(/(^|[\s\p{Ps}\p{Pi}"'])[_*~]+(?=www\.)/giu, (match) =>
    ' '.repeat(match.length)
  )
  for (const link of linkify.match(text) ?? []) {
    if (link.schema) {
      continue
    }
    let previousEnd = 0
    for (const name of link.raw.matchAll(WWW_NAME)) {
      // The raw match can run past inline markup into unrelated bold text. Let Markdown decide then.
      if (/[*`\\]|~~|\[|_[.#=&-]|&[#\w]{1,32};/.test(link.raw.slice(previousEnd, name.index + 1))) {
        break
      }
      names.set(link.index + name.index + 1, name[0].slice(1))
      previousEnd = name.index + name[0].length
    }
  }
  return names
}

export function boundLinkifyUrls(markdown: MarkdownIt): void {
  const { linkify } = markdown
  const byParagraph = new WeakMap<StateInline, Map<number, string>>()
  markdown.inline.ruler.before('emphasis', 'www-dunder', (state, silent) => {
    if (
      !state.src.startsWith('__', state.pos) ||
      state.level > 0 ||
      state.pos === 0 ||
      !'./#=&-'.includes(state.src[state.pos - 1]!)
    ) {
      return false
    }
    let paths = byParagraph.get(state)
    if (!paths) {
      paths = wwwNames(linkify, state.src)
      byParagraph.set(state, paths)
    }
    const name = paths.get(state.pos)
    if (!name || state.pos + name.length > state.posMax) {
      return false
    }
    if (!silent) {
      state.pending += name
    }
    state.pos += name.length
    return true
  })

  // Split prose punctuation first so suffixes like ）。 stay outside URL paths.
  const match = linkify.match.bind(linkify)
  const matchAtStart = linkify.matchAtStart.bind(linkify)

  linkify.match = (text) => {
    const links: NonNullable<ReturnType<Linkify['match']>> = []
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const candidate of match(piece) ?? []) {
          // Leave README.md and setup.py alone. Only www. links can omit the scheme.
          if (!candidate.schema && !/^www\./i.test(candidate.raw)) {
            continue
          }
          const link = trimWebLink(candidate)
          if (link) {
            link.index += offset
            link.lastIndex += offset
            links.push(link)
          }
        }
      }
      offset += piece.length
    })
    return links
  }
  linkify.matchAtStart = (text) => {
    const end = findProseUrlEnd(text)
    const link = matchAtStart(end === -1 ? text : text.slice(0, end))
    return link && trimWebLink(link)
  }
}
