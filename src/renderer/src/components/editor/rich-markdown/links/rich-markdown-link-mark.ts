import { getMarkRange, mergeAttributes, type PasteRuleFinder, type PasteRuleMatch } from '@tiptap/core'
import Link from '@tiptap/extension-link'
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { find as findLinks } from 'linkifyjs'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../../shared/text/prose-url-boundary'
import { encodeMarkdownLinkDestination } from '../../markdown/source-scanning/markdown-link-destination'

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

function autolinkHrefForText(text: string, defaultProtocol: string): string | undefined {
  if (!isGfmAutolinkText(text) || !shouldLinkUrl(text)) return undefined
  return findLinks(text, { defaultProtocol }).find((item) => item.isLink && item.value === text)?.href
}

function previousTextWasAutolink(
  doc: ProseMirrorNode,
  href: unknown,
  type: Parameters<typeof getMarkRange>[1],
  defaultProtocol: string
): boolean {
  let matched = false
  doc.descendants((node, pos) => {
    if (matched || !node.isText) return
    const mark = node.marks.find((candidate) => candidate.type === type)
    if (!mark || mark.attrs.href !== href) return
    const range = getMarkRange(doc.resolve(pos), type)
    if (!range || range.from !== pos) return
    if (autolinkHrefForText(doc.textBetween(range.from, range.to), defaultProtocol) === href) {
      matched = true
    }
  })
  return matched
}

export const RichMarkdownLink = Link.extend({
  renderMarkdown: (node, helpers, context) =>
    Link.config.renderMarkdown?.(
      {
        ...node,
        attrs: { ...node.attrs, href: encodeMarkdownLinkDestination(node.attrs?.href ?? '') }
      },
      helpers,
      context
    ) ?? '',
  addAttributes() {
    return {
      ...this.parent?.(),
      autolink: {
        default: false,
        parseHTML: () => false,
        renderHTML: () => ({})
      }
    }
  },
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
      new Plugin({
        key: new PluginKey('richMarkdownLinkAutolinkDestination'),
        appendTransaction: (transactions, oldState, newState) => {
          if (!transactions.some((transaction) => transaction.docChanged)) return null
          const links = new Map<string, { from: number; to: number; mark: Mark }>()
          newState.doc.descendants((node, pos) => {
            if (!node.isText) return
            const mark = node.marks.find((candidate) => candidate.type === type)
            if (!mark) return
            const range = getMarkRange(newState.doc.resolve(pos), type)
            if (!range || range.from !== pos) return
            links.set(`${range.from}:${range.to}`, { ...range, mark })
          })
          let transaction = newState.tr
          let changed = false
          for (const { from, to, mark } of links.values()) {
            const text = newState.doc.textBetween(from, to)
            const href = mark.attrs.href
            const tracked = mark.attrs.autolink === true || previousTextWasAutolink(oldState.doc, href, type, defaultProtocol)
            const nextHref = autolinkHrefForText(text, defaultProtocol)
            if (tracked) {
              if (!nextHref) {
                transaction.removeMark(from, to, type)
                changed = true
              } else if (href !== nextHref || mark.attrs.autolink !== true) {
                transaction.addMark(from, to, type.create({ ...mark.attrs, href: nextHref, autolink: true }))
                changed = true
              }
            } else if (nextHref === href && mark.attrs.autolink !== true) {
              transaction.addMark(from, to, type.create({ ...mark.attrs, autolink: true }))
              changed = true
            }
          }
          return changed ? transaction : null
        }
      }),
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
