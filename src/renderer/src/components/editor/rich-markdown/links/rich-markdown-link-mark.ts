import {
  getExtensionField,
  mergeAttributes,
  type PasteRuleFinder,
  type PasteRuleMatch
} from '@tiptap/core'
import Link from '@tiptap/extension-link'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { find as findLinks } from 'linkifyjs'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../../shared/text/prose-url-boundary'
import { encodeMarkdownLinkDestination } from '../../markdown/source-scanning/markdown-link-destination'
import { emphasisShortcutPatterns } from '../schema/rich-markdown-emphasis-shortcuts'
import { typedLinkStaysText } from './rich-markdown-typed-link'
import {
  correctMarkInputRule,
  delimiterBeforeLinkRule,
  typedLinkConversionKey
} from '../schema/rich-markdown-mark-input-rule'

function isFileUri(href: unknown): href is string {
  return typeof href === 'string' && /^file:/i.test(href.trim())
}

const GFM_AUTOLINK_START = /^(?:[a-z][a-z0-9+-]*:|www\.)/i
const EMAIL_ADDRESS = /^[^\s@/]+@[^\s@/]+$/
// Linkify counts leading tildes in an email, so `~~` typed before one still opens strikethrough.
const TYPED_EMAIL_ADDRESS = /^(?!~~)[^\s@/]+@[^\s@/]+$/
const STRIKE_PASTE = emphasisShortcutPatterns('~~').paste

// Linkify links any name ending in a TLD (README.md, lib.rs); GFM needs a scheme, www. or an email.
function isGfmAutolinkText(text: string, typed = false): boolean {
  return GFM_AUTOLINK_START.test(text) || (typed ? TYPED_EMAIL_ADDRESS : EMAIL_ADDRESS).test(text)
}

const { shouldAutoLink: tiptapShouldAutoLink } = Link.options

// A url run into CJK prose cannot be shortened, so it stays plain text.
function shouldLinkUrl(url: string): boolean {
  return findProseUrlEnd(url) === -1 && tiptapShouldAutoLink(url)
}

function shouldAutoLink(url: string, typed = false): boolean {
  return isGfmAutolinkText(url, typed) && shouldLinkUrl(url)
}

// A prose boundary can restart link detection without starting a strike span.
function hasPairedTildes(piece: string, match: PasteRuleMatch): boolean {
  if (!match.text.startsWith('~~')) {
    return false
  }
  const closing = piece.indexOf('~~', match.index + 2)
  return closing !== -1 && !/\s/.test(piece[closing - 1])
}

// Linkify reads CJK punctuation as part of a url, so pasted text is matched one prose piece at a time.
function findBetweenProseTerminators(find: PasteRuleFinder): PasteRuleFinder {
  if (typeof find !== 'function') {
    return find
  }
  return (text, event) => {
    const matches: PasteRuleMatch[] = []
    const openings = new Set<number>()
    const delimiters = new Set<number>()
    for (const match of text.matchAll(STRIKE_PASTE)) {
      const end = match.index + match[0].length
      const start = end - match[1].length
      openings.add(start)
      delimiters
        .add(start)
        .add(start + 1)
        .add(end - 2)
        .add(end - 1)
    }
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const found of find(piece, event) ?? []) {
          const start = offset + found.index
          const end = start + found.text.length
          const trim = openings.has(start) ? 2 : 0
          const trailingTrim =
            !trim &&
            found.text.endsWith('~~') &&
            openings.has(start - 2) &&
            delimiters.has(end - 2) &&
            delimiters.has(end - 1)
              ? 2
              : 0
          // Removing a delimiter inside a link would hide part of its destination.
          let pos = start + trim
          while (pos < end - trailingTrim && !delimiters.has(pos)) {
            pos++
          }
          if (pos < end - trailingTrim) {
            continue
          }
          if (trim || trailingTrim) {
            const address = found.text.slice(trim, found.text.length - trailingTrim)
            const validated = find(address, event)?.find((item) => item.text === address)
            if (validated) {
              matches.push({ ...validated, index: start + trim })
            }
            continue
          }
          if (!hasPairedTildes(piece, found)) {
            matches.push({ ...found, index: start })
          }
        }
      }
      offset += piece.length
    })
    return matches
  }
}

export const RichMarkdownLink = Link.extend({
  // @tiptap/markdown marks parsed text nodes only, so an image or inline HTML in a link lost its target.
  parseMarkdown: (token, helpers) => {
    const attrs = { href: token.href, title: token.title || null }
    const content = helpers
      .parseInline(token.tokens ?? [])
      .map((node) =>
        node.type === 'image' || node.type === 'rawMarkdownHtmlInline'
          ? { ...node, marks: [...(node.marks ?? []), { type: 'link', attrs }] }
          : node
      )
    return helpers.applyMark('link', content, attrs)
  },
  renderMarkdown: (node, helpers, context) =>
    Link.config.renderMarkdown?.(
      {
        ...node,
        attrs: {
          ...node.attrs,
          href: encodeMarkdownLinkDestination(node.attrs?.href ?? ''),
          title: node.attrs?.title?.replace(/["\\]/g, '\\$&')
        }
      },
      helpers,
      context
    ) ?? '',
  addOptions() {
    return {
      ...this.parent!(),
      // Tiptap's linkOnPaste shares shouldAutoLink; the selection paste plugin below skips the GFM check.
      linkOnPaste: false,
      shouldAutoLink: (url) => shouldAutoLink(url, true)
    }
  },
  addProseMirrorPlugins() {
    const { editor, type } = this
    const { defaultProtocol } = this.options
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        key: new PluginKey('richMarkdownLinkSelectionOnPaste'),
        props: {
          // Pasting a url over selected text links it, so example.com still turns the selection into a link.
          handlePaste: (view, _event, slice) => {
            if (view.state.selection.empty) {
              return false
            }
            // A line copied with its newline still links; an image or a second line must paste.
            const lines = slice.content
              .textBetween(0, slice.content.size, '\n', (leaf) =>
                leaf.type.name === 'hardBreak' ? '\n' : ' '
              )
              .split('\n')
              .filter(Boolean)
            if (lines.length !== 1) {
              return false
            }
            const [text] = lines
            const link = findLinks(text, { defaultProtocol }).find(
              (item) => item.isLink && item.value === text
            )
            return (
              link !== undefined &&
              shouldLinkUrl(link.value) &&
              editor.commands.setMark(type, { href: link.href })
            )
          }
        }
      })
    ]
  },
  addInputRules() {
    // Tiptap's `markdownLinks` option would also convert pasted text.
    const markdownRules = getExtensionField<NonNullable<typeof Link.config.addInputRules>>(
      Link,
      'addInputRules',
      { ...this, options: { ...this.options, markdownLinks: true } }
    )
    const typedLinkRules = markdownRules().map((rule) => {
      const { handler } = rule
      rule.handler = (props) => {
        if (typedLinkStaysText(props, this.type)) {
          return null
        }
        const result = handler(props)
        if (result !== null && props.state.tr.steps.length) {
          props.state.tr.setMeta(typedLinkConversionKey, true)
        }
        return result
      }
      return correctMarkInputRule(rule, this.type, { checkDelimiters: false })
    })
    return [delimiterBeforeLinkRule(this.type), ...typedLinkRules]
  },
  addPasteRules() {
    const pasteRules = getExtensionField<NonNullable<typeof Link.config.addPasteRules>>(
      Link,
      'addPasteRules',
      {
        ...this,
        options: {
          ...this.options,
          shouldAutoLink: (url: string) => shouldAutoLink(url)
        }
      }
    )
    const rules = pasteRules?.() ?? []
    for (const rule of rules) {
      rule.find = findBetweenProseTerminators(rule.find)
    }
    return rules
  },
  // Why: Tiptap blanks file: hrefs in clipboard HTML, so copy/paste dropped those links. Admitting
  // them only in HTML transfer keeps autolink and plain-URL paste rules ignoring bare file: text.
  parseHTML() {
    return [
      {
        tag: 'a[href]',
        getAttrs: (dom) => (isFileUri(dom.getAttribute('href')) ? null : false)
      },
      ...(this.parent?.() ?? [])
    ]
  },
  renderHTML({ HTMLAttributes, mark }) {
    if (isFileUri(HTMLAttributes.href)) {
      return ['a', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0]
    }
    return this.parent?.({ HTMLAttributes, mark }) ?? ['a', HTMLAttributes, 0]
  }
})
