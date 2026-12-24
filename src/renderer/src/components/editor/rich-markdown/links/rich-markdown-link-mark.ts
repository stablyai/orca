import {
  getExtensionField,
  mergeAttributes,
  type InputRule,
  type PasteRuleFinder,
  type PasteRuleMatch
} from '@tiptap/core'
import Link from '@tiptap/extension-link'
import type { MarkType } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { find as findLinks } from 'linkifyjs'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../../shared/text/prose-url-boundary'
import { encodeMarkdownLinkDestination } from '../../markdown/source-scanning/markdown-link-destination'
import { correctMarkInputRule } from '../schema/rich-markdown-mark-input-rule'

function isFileUri(href: unknown): href is string {
  return typeof href === 'string' && /^file:/i.test(href.trim())
}

const GFM_AUTOLINK_START = /^(?:[a-z][a-z0-9+-]*:|www\.)/i
const EMAIL_ADDRESS = /^[^\s@/]+@[^\s@/]+$/

// Linkify links any name ending in a TLD (README.md, lib.rs); GFM needs a scheme, www. or an email.
function isGfmAutolinkText(text: string): boolean {
  return GFM_AUTOLINK_START.test(text) || EMAIL_ADDRESS.test(text)
}

const { shouldAutoLink: tiptapShouldAutoLink } = Link.options

// A url run into CJK prose cannot be shortened, so it stays plain text.
function shouldLinkUrl(url: string): boolean {
  return findProseUrlEnd(url) === -1 && tiptapShouldAutoLink(url)
}

// Linkify reads CJK punctuation as part of a url, so pasted text is matched one prose piece at a time.
function findBetweenProseTerminators(find: PasteRuleFinder): PasteRuleFinder {
  if (typeof find !== 'function') {
    return find
  }
  return (text, event) => {
    const matches: PasteRuleMatch[] = []
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const match of find(piece, event) ?? []) {
          matches.push({ ...match, index: match.index + offset })
        }
      }
      offset += piece.length
    })
    return matches
  }
}

// Edge spaces move out of a link, and a label that is only math loses it.
const UNSTABLE_LABEL = /^\[(?:\s|[^\]]*\$[^\]]*\$)|\s\]\(/
// Escapes, HTML, code, doc links and a scheme written with an entity mean something else in Markdown, as does a title
// that runs on into a later quote.
const UNSTABLE_TARGET = /\]\((?:.*(?:[\\<`]|\[\[)|[^/?#\s]*&|\S+\s+(["']).*\1.*\1\)$)/
// After these at the start of a line, the next space or Enter would start a block and drop the link.
const BLOCK_MARKER_LABEL = /^\s*\[(?:[-—+*>_~`]+|#+|\d+\.|\[x)$/
const INDEXED_VALUE = /(?:[\p{Script=Latin}\d$)\]]_*|\?\.)$/u

function staysText(
  { state, range, match }: Parameters<InputRule['handler']>[0],
  type: MarkType
): boolean {
  if (UNSTABLE_LABEL.test(match[0]) || UNSTABLE_TARGET.test(match[0])) {
    return true
  }
  const { doc } = state
  const labelStart = doc.resolve(range.from)
  const labelEnd = range.from + match[0].indexOf('](')
  const line = doc.textBetween(labelStart.start(), labelEnd)
  // An odd number of `$$` leaves a formula open.
  if (BLOCK_MARKER_LABEL.test(line) || line.split('$$').length % 2 === 0) {
    return true
  }
  let targetRuns = 0
  doc.nodesBetween(labelEnd, range.to, (node) => {
    targetRuns += node.isText ? 1 : 0
  })
  // Formatting inside the address already removed characters from it, and a link in the label would be replaced.
  if (targetRuns > 1 || doc.rangeHasMark(range.from, labelEnd, type)) {
    return true
  }
  // Text like `handlers[0](event)` is code, unless a link or a full address shows otherwise.
  const before = labelStart.nodeBefore
  return (
    before !== null &&
    INDEXED_VALUE.test(before.text ?? '') &&
    !type.isInSet(before.marks) &&
    !/^[a-z]+:/i.test(match.data?.href)
  )
}

export const RichMarkdownLink = Link.extend({
  // @tiptap/markdown applies a parsed mark to text nodes only, so an image inside a link lost its target.
  parseMarkdown: (token, helpers) => {
    const attrs = { href: token.href, title: token.title || null }
    const content = helpers
      .parseInline(token.tokens ?? [])
      .map((node) =>
        node.type === 'image'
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
      shouldAutoLink: (url) => isGfmAutolinkText(url) && shouldLinkUrl(url)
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
            const text = slice.content.textBetween(0, slice.content.size)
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
    return markdownRules().map((rule) => {
      const { handler } = rule
      rule.handler = (props) => (staysText(props, this.type) ? null : handler(props))
      return correctMarkInputRule(rule, this.type)
    })
  },
  addPasteRules() {
    const rules = this.parent?.() ?? []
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
