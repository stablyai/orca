import type { PhrasingContent } from 'mdast'
import type MarkdownIt from 'markdown-it'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import { plainText, pushText } from './mobile-markdown-plain-text'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../src/shared/text/prose-url-boundary'

type Linkify = MarkdownIt['linkify']
type Link = NonNullable<ReturnType<Linkify['matchAtStart']>>

// A scheme, email, or fuzzy host needs one of these markers. Skip linkify-it's full regex on prose.
const LINK_MARKER = /[:@]|\/\/|localhost|www\.|\.\S/i

const MAX_URL_MARKERS = 64

function trimWebLink(link: Link): Link | null {
  const { raw } = link
  if (!/^(?:https?:\/\/|www\.)/i.test(raw)) {
    return link
  }
  let end = raw.length
  // A www. link is parsed after emphasis, so the underscores left in its path are literal.
  const punctuation = link.schema ? '?!.,:*_~' : '?!.,:*~'
  while (end && punctuation.includes(raw[end - 1])) {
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
  // Only the last underscore run can close emphasis in a URL like /file_?_.
  end += /^[?!.,_]*_[?!.,]+(?=_)/.exec(raw.slice(end))?.[0].length ?? 0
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
function bordersUrl(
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
  if (!previous || previous.type === 'text' || !bordersUrl(tokens, end - 1, -1, '_')) {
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
  if (
    label?.type !== 'text' ||
    (tokens[end]?.type === 'text' && previous === link && /^www\./i.test(label.value))
  ) {
    return text
  }
  const suffix = /^[?!.,_]*_/.exec(text)?.[0]
  if (
    !suffix ||
    /[\p{L}\p{N}]/u.test(text[suffix.length] ?? '') ||
    (suffix[0] !== '?' && /^https?:\/\/[^/?#]+$/i.test(link.url))
  ) {
    return text
  }
  link.url += suffix
  label.value += suffix
  return text.slice(suffix.length)
}

// A `%20` or other code marks a web address, not a file path.
function hasEncodedLink(node: PhrasingContent): boolean {
  return node.type === 'link'
    ? /%[\da-f]{2}/i.test(plainText(node))
    : 'children' in node && node.children.some(hasEncodedLink)
}

const PATH_FLANK = /[\w\\/]/

// Keep a/__tests__/x.ts whole, but leave Markdown emphasis around a web address intact.
export function appendLiteralPath(
  tokens: readonly Token[],
  opening: number,
  inner: { nodes: PhrasingContent[]; next: number },
  nodes: PhrasingContent[]
): boolean {
  const previous = nodes.at(-1)
  const before = previous?.type === 'text' ? previous.value.slice(-1) : ''
  const next = tokens[inner.next + 1]
  const after = next?.type === 'text' ? next.content : ''
  if (!PATH_FLANK.test(before) && !PATH_FLANK.test(after[0] ?? '')) {
    return false
  }
  const startsInUrl = bordersUrl(tokens, opening + 1, 1, '_')
  const marker = tokens[opening]!.markup
  if (/[\\/]/.test(before) || (startsInUrl && /^[\\/]/.test(after))) {
    const literal = inner.nodes.map(plainText).join('')
    if (!inner.nodes.some(hasEncodedLink) && !/\s|https?:\/\//i.test(literal)) {
      pushText(nodes, marker + literal + marker)
      return true
    }
  }
  if (
    (startsInUrl && !(/[\\/]/.test(before) && /^[_+.-]*[\p{L}\p{N}\\/]/u.test(after))) ||
    (!PATH_FLANK.test(before) && after[0] === '_' && bordersUrl(tokens, inner.next - 1, -1))
  ) {
    return false
  }
  const endsInUrl = !startsInUrl && bordersUrl(tokens, inner.next - 1, -1, '_')
  pushText(nodes, marker)
  for (const child of inner.nodes) {
    if (endsInUrl && child.type !== 'text') {
      nodes.push(child)
      continue
    }
    const literal = plainText(child)
    const webLink =
      child.type !== 'text' &&
      child.type !== 'inlineCode' &&
      (child.type !== 'link' || child.url === literal || child.url === `http://${literal}`) &&
      /^(?:https?:\/\/|www\.)/i.test(literal)
    if (webLink && !startsInUrl) {
      nodes.push(child)
    } else {
      pushText(nodes, literal)
    }
  }
  pushText(nodes, keepUrlSuffix(tokens, inner.next, nodes.at(-1), marker))
  return true
}

const WWW_NAME = /[./#=&-](_{1,2})[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*\1/gu

// Scheme-less links are recognized after emphasis. Index literal underscore names once per paragraph.
function wwwNames(linkify: Linkify, source: string): Map<number, string> {
  const names = new Map<number, string>()
  if (!/www\./i.test(source) || source.search(WWW_NAME) < 0) {
    return names
  }
  // Mask overlapping schemes here. Linkify scans each one to the end of the same run.
  const bare = source.replace(/(?:\/\/|mailto:)\S*(?:\/\/|mailto:)\S*/gi, (tail) =>
    ' '.repeat(tail.length)
  )
  // Hide leading emphasis while preserving the source offsets.
  const text = bare.replace(/(^|[\s\p{Ps}\p{Pi}"'])[_*~]+(?=www\.)/giu, (match) =>
    ' '.repeat(match.length)
  )
  for (const link of linkify.match(text) ?? []) {
    if (link.schema) {
      continue
    }
    let previousEnd = 0
    for (const name of link.raw.matchAll(WWW_NAME)) {
      // The raw match can run past inline markup into unrelated bold text. Let Markdown decide then.
      const before = link.raw.slice(previousEnd, name.index + 1)
      if (
        /[*`\\]|~~|\[|_[.#=&-]|&[#\w]{1,32};/.test(before) ||
        (source[link.index - 1] === '~' && /~[./#=&-]/.test(before))
      ) {
        break
      }
      names.set(link.index + name.index + 1, name[0].slice(1))
      previousEnd = name.index + name[0].length
    }
  }
  return names
}

export function configureProseLinkify(markdown: MarkdownIt): void {
  const { linkify } = markdown
  // Without a scheme, GFM links only www. hosts and emails, whatever their ending; linkify-it lists a few.
  linkify.onCompile = () => {
    const { re } = linkify
    const beforeHost = `(^|(?![\\\\./@_-])(?:[$+<=>^\`|\uff5c]|${re.src_ZPCc}))`
    Object.assign(re, {
      tpl_link_no_ip_fuzzy: `${beforeHost}((?=www\\.)${re.tpl_host_port_no_ip_fuzzy_strict}${re.src_path})`,
      // Starting inside `billing=ops@`, `o'brien@` or `müller@` mails someone else; `icon@2x.png` and `C:\jo@acme.dev\a.md` are files.
      tpl_email_fuzzy: `(^|[^\\w\u00c0-\u036f.+/\\\\&=$-])(?<!\\w[!#%'*?^{}~\u2019])([\\w.+-][\\w.+&-]*@(?![\\d.]+x\\.(?:png|jpe?g|webp|gif)\\b)(?:(?![\\w.-]*[$+=^\`|~])${re.tpl_host_fuzzy_strict}|(?:[\\w-]+\\.)+[\\w-]*[a-z](?![\\w\u00c0-\u024f-]|\\.(?!$|${re.src_ZPCc}))))`
    })
  }
  linkify.tlds('[a-z]{2,63}', true)
  // An underscore at the end of a URL may close emphasis but cannot start it between links.
  markdown.inline.ruler2.before('balance_pairs', 'url-underscore', (state) => {
    let start = -1
    let end = -1
    for (const [index, delimiter] of state.delimiters.entries()) {
      if (delimiter.marker !== 0x5f) {
        start = -1
        continue
      }
      if (state.tokens[delimiter.token - 1]?.markup === 'linkify') {
        start = index
        end = index + delimiter.length
      }
      if (index < end) {
        delimiter.open = false
      } else if (start !== -1) {
        // A matching closer in the prose leaves the URL's own underscores intact.
        if (delimiter.close && !delimiter.open && delimiter.length === end - start) {
          for (let i = start; i < end; i++) {
            state.delimiters[i]!.close = false
          }
        }
        start = -1
      }
    }
    return false
  })
  const byParagraph = new WeakMap<StateInline, Map<number, string>>()
  markdown.inline.ruler.before('emphasis', 'www-name', (state, silent) => {
    if (
      state.src[state.pos] !== '_' ||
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

  const pretest = linkify.pretest.bind(linkify)
  const test = linkify.test.bind(linkify)
  const match = linkify.match.bind(linkify)
  const matchAtStart = linkify.matchAtStart.bind(linkify)

  linkify.pretest = (text) => LINK_MARKER.test(text) && pretest(text)
  linkify.test = (text) => LINK_MARKER.test(text) && test(text)

  // Split at prose punctuation first so non-ASCII suffixes like ）。 stay outside the URL.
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
