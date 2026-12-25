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
import { typedLinkStaysText } from './rich-markdown-typed-link'
import {
  correctMarkInputRule,
  delimiterAfterLinkRule,
  delimiterBeforeLinkRule,
  typedLinkOpeners
} from '../schema/rich-markdown-mark-input-rule'

function isFileUri(href: unknown): href is string {
  return typeof href === 'string' && /^file:/i.test(href.trim())
}

const GFM_AUTOLINK_START = /^(?:[a-z][a-z0-9+-]*:|www\.)/i
const EMAIL_ADDRESS = /^[^\s@/]+@[^\s@/]+$/
// Linkify counts leading tildes in an email, so `~~` typed before one still opens strikethrough.
const TYPED_EMAIL_ADDRESS = /^(?!~~)[^\s@/]+@[^\s@/]+$/
// Linkify reads leading `~~` as part of an email, so strikethrough around one must drop them from its address.
const STRIKETHROUGH_SPAN = /^~~(?!\s)(?:[^~]|~(?!~))+(?<!\s)~~/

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
        for (const found of find(piece, event) ?? []) {
          const strike = found.text.startsWith('~~')
            ? STRIKETHROUGH_SPAN.exec(piece.slice(found.index))
            : null
          if (!strike) {
            matches.push({ ...found, index: found.index + offset })
            continue
          }
          // Removing the closing delimiter inside an address would change the displayed recipient.
          if (found.text.length > strike[0].length - 2) {
            continue
          }
          const text = found.text.slice(2)
          const href = found.data?.href
          matches.push({
            ...found,
            text,
            index: found.index + 2 + offset,
            data: {
              ...found.data,
              href:
                typeof href === 'string' && href.endsWith(found.text)
                  ? href.slice(0, -found.text.length) + text
                  : href
            }
          })
        }
      }
      offset += piece.length
    })
    return matches
  }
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
      shouldAutoLink: (url) => shouldAutoLink(url, true)
    }
  },
  addProseMirrorPlugins() {
    const { editor, type } = this
    const { defaultProtocol } = this.options
    return [
      ...(this.parent?.() ?? []),
      typedLinkOpeners,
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
    const typedLinkRules = markdownRules().map((rule) => {
      const { handler } = rule
      rule.handler = (props) => (typedLinkStaysText(props, this.type) ? null : handler(props))
      return correctMarkInputRule(rule, this.type, { checkDelimiters: false })
    })
    return [
      delimiterBeforeLinkRule(this.type),
      delimiterAfterLinkRule(this.type),
      ...typedLinkRules
    ]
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
