import {
  getMarkRange,
  InputRule,
  mergeAttributes,
  type Editor,
  type JSONContent,
  type MarkdownRendererHelpers,
  type PasteRuleFinder,
  type PasteRuleMatch
} from '@tiptap/core'
import { pasteRegexMatch as findBacktickCode } from '@tiptap/extension-code'
import Link from '@tiptap/extension-link'
import { Fragment, Mark, Slice, type MarkType, type Node, type ResolvedPos } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { AddMarkStep, ReplaceStep } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { find as findLinks } from 'linkifyjs'
import { findProseUrlEnd, splitAtProseUrlTerminators } from '#shared/text/prose-url-boundary'
import { encodeMarkdownLinkDestination } from '../../markdown/source-scanning/markdown-link-destination'
import { parse, sourceContexts } from '../document/rich-markdown-source-blocks'
import { isBulkFormattingFollowUp } from '../clipboard/rich-markdown-bulk-edit'
import { createBareLinkSyncPlugin, createCodeUrlPlugin } from './rich-markdown-bare-link-sync'
import { createRichMarkdownLinkEdgePlugin } from './rich-markdown-link-edge'

function isFileUri(href: unknown): href is string {
  return typeof href === 'string' && /^file:/i.test(href.trim())
}

const GFM_AUTOLINK_START = /^(?:[a-z][a-z0-9+-]*:|www\.)/i
const EMAIL_ADDRESS = /^[^\s@/]+@[^\s@/]+$/

// Linkify links any name ending in a TLD (README.md, lib.rs); GFM needs a scheme, www. or an email.
export function isGfmAutolinkText(text: string): boolean {
  return GFM_AUTOLINK_START.test(text) || EMAIL_ADDRESS.test(text)
}

const { shouldAutoLink: tiptapShouldAutoLink } = Link.options

// A url run into CJK prose cannot be shortened, so it stays plain text.
function shouldLinkUrl(url: string): boolean {
  return findProseUrlEnd(url) === -1 && tiptapShouldAutoLink(url)
}

export function startsInCode({ doc, schema }: EditorState, from: number): boolean {
  return doc.rangeHasMark(from, from + 1, schema.marks.code)
}

// Linkify reads CJK punctuation as part of a url, so pasted text is matched one prose piece at a time.
function findBetweenProseTerminators(find: PasteRuleFinder): PasteRuleFinder {
  if (typeof find !== 'function') {
    return find
  }
  return (text, event) => {
    const matches: PasteRuleMatch[] = []
    // The rule that turns these backticks into code runs after this one.
    const codeSpans = findBacktickCode(text)
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const match of find(piece, event) ?? []) {
          const index = match.index + offset
          if (
            !codeSpans.some((code) => index > code.index && index < code.index + code.text.length)
          ) {
            matches.push({ ...match, index })
          }
        }
      }
      offset += piece.length
    })
    return matches
  }
}

export function renderRichMarkdownLink(
  node: JSONContent,
  helpers: Pick<MarkdownRendererHelpers, 'renderChildren'>
): string {
  const href = encodeMarkdownLinkDestination(node.attrs?.href ?? '')
  const title = node.attrs?.title?.replace(/["\\]/g, '\\$&')
  return `[${helpers.renderChildren(node)}](${href}${title ? ` "${title}"` : ''})`
}

// Autolink has already seen the pasted text, and the paste rule links its URLs.
function skipAutolinkAfterBulkPaste(plugin: Plugin): Plugin {
  const append = plugin.spec.appendTransaction
  if (!append) {
    return plugin
  }
  return new Plugin({
    ...plugin.spec,
    appendTransaction: (transactions, oldState, state) =>
      isBulkFormattingFollowUp(transactions)
        ? null
        : append.call(plugin, transactions, oldState, state)
  })
}

// A marker typed at the edge of a link has the link mark too; deleting it keeps the link.
export function isPartOfLinkAt(
  $pos: ResolvedPos,
  { from, to }: { from: number; to: number },
  type: MarkType
): boolean {
  const link = getMarkRange($pos, type)
  return !!link && from >= link.from && to <= link.to && to - from < link.to - link.from
}

// Text typed at a block start joins the link after it. Only wrapping markers are typed outside the link.
function typeOutsideLinkAtBlockStart(view: EditorView, type: MarkType): void {
  const { selection, storedMarks, tr } = view.state
  const marks = selection.$from.marks()
  if (
    selection.empty &&
    selection.$from.parentOffset === 0 &&
    !storedMarks &&
    type.isInSet(marks)
  ) {
    view.dispatch(tr.setStoredMarks(type.removeFromSet(marks)))
  }
}

// Math and image alt text keep a bare URL's text, so only a link with its own label loses its target.
export function linksOnlyUrls(doc: Node, from: number, to: number, type: MarkType): boolean {
  let onlyUrls = true
  doc.nodesBetween(from, to, (node) => {
    const link = type.isInSet(node.marks)
    const text = node.text ?? ''
    onlyUrls &&=
      !link ||
      (isGfmAutolinkText(text) &&
        ['', 'http://', 'mailto:'].some((prefix) => `${prefix}${text}`.startsWith(link.attrs.href)))
  })
  return onlyUrls
}

// A label often omits the scheme, www. or final slash of the same address.
const canonicalUrl = (url: string): string =>
  (URL.parse(url)?.href ?? url).replace(/^https?:\/\/(?:www\.)?/, 'https://').replace(/\/$/, '')

function hasExplicitLink(content: Fragment, type: MarkType, href: string): boolean {
  const normalizedHref = canonicalUrl(href)
  return content.content.some((node) => {
    const link = type.isInSet(node.marks)
    if (
      link &&
      ((typeof link.attrs.href === 'string' && canonicalUrl(link.attrs.href) !== normalizedHref) ||
        link.attrs.title)
    ) {
      return true
    }
    return node.childCount > 0 && hasExplicitLink(node.content, type, href)
  })
}

function withTextMarks(content: Fragment, marks: readonly Mark[]): Fragment {
  return Fragment.fromArray(
    content.content.map((node) =>
      node.isText ? node.mark(marks) : node.copy(withTextMarks(node.content, marks))
    )
  )
}

// A label such as $x$ can reopen as math without its link. Check only the converted span.
function linkSurvivesSave(editor: Editor, label: Fragment): boolean {
  const context = sourceContexts.get(editor)
  if (!context || !label.content.every((node) => editor.schema.marks.link.isInSet(node.marks))) {
    return false
  }
  const { schema } = editor
  const doc = schema.topNodeType.create(null, schema.nodes.paragraph.create(null, label))
  try {
    return parse(editor, context, context.serialize(doc)).eq(doc)
  } catch {
    return false
  }
}

const MAX_TYPED_LINK = 500
// Protect the address and optional title while the closing ')' is still missing.
const OPEN_DESTINATION = /\]\((?:[^\s()]|\([^\s()]*\))*(?:\([^\s()]*|\s+["'“‘][^"'”’]*)?$/

function typedLinkRule(editor: Editor, type: MarkType, rule: InputRule): InputRule {
  const { find } = rule
  return new InputRule({
    find(text) {
      if (
        !text.endsWith(')') ||
        typeof find !== 'function' ||
        !text.slice(-MAX_TYPED_LINK).includes('](')
      ) {
        return null
      }
      const match = find(text)
      if (!match?.replaceWith || !match.data || match.text.length > MAX_TYPED_LINK) {
        return null
      }
      const before = text.slice(0, match.index)
      if (
        /[\\<>`]|&#?\w+;/.test(match.text) ||
        match.replaceWith.trim() !== match.replaceWith ||
        /["'“”‘’]/.test(match.data.title ?? '') ||
        before.endsWith('[') ||
        // Brackets inside an open $$ belong to the formula.
        /\$\$[^$]*$/.test(before) ||
        // Tiptap skips an escaped backtick here, but its code shortcut does not.
        /\\`[^`]*$/.test(before) ||
        OPEN_DESTINATION.test(before.slice(-MAX_TYPED_LINK)) ||
        // A block shortcut can consume Enter before it inserts a newline.
        /^\s*(?:[-+]|#{1,6}|\*{1,3}|_{1,3}|~{1,2}|~~~[a-z]*)$/.test(before + match.replaceWith)
      ) {
        return null
      }
      return match
    },
    handler(props) {
      const { range, state, match } = props
      const { from, to } = range
      const { doc, tr } = state
      if (doc.textBetween(from, to) !== match[0]) {
        return null
      }
      const { nodeBefore, nodeAfter } = doc.resolve(from)
      const $end = doc.resolve(to)
      const href = match.data?.href
      const previous = type.isInSet(nodeBefore?.marks ?? [])
      const next = type.isInSet($end.nodeAfter?.marks ?? [])
      const labelEnd = from + 1 + match[1].length
      // Don't turn handlers[0](event) into a link or merge two adjacent identical links.
      if (
        typeof href !== 'string' ||
        (!previous && /[\w)\]]$/.test(nodeBefore?.text ?? '') && !GFM_AUTOLINK_START.test(href)) ||
        previous?.attrs.href === href ||
        next?.attrs.href === href ||
        nodeAfter?.marks.some((mark) => mark.type.spec.code) ||
        doc.rangeHasMark(from, labelEnd, type)
      ) {
        return null
      }
      // A pasted URL may already be linked, including the closing parenthesis.
      const marks = type.removeFromSet($end.nodeBefore?.marks ?? [])
      // An emphasis pair that starts before '[' has already taken a character from the label.
      if (!Mark.sameSet(type.removeFromSet(nodeAfter?.marks ?? []), marks)) {
        return null
      }
      for (const node of doc.slice(labelEnd, to).content.content) {
        const link = type.isInSet(node.marks)
        if (
          !node.isText ||
          !Mark.sameSet(type.removeFromSet(node.marks), marks) ||
          (link &&
            (link.attrs.href !== href ||
              link.attrs.title ||
              (node.text !== href && node.text !== `${href})`)))
        ) {
          return null
        }
      }
      if (
        rule.handler(props) === null ||
        !linkSurvivesSave(editor, tr.doc.slice(from, labelEnd - 1).content)
      ) {
        return null
      }
      tr.setStoredMarks(marks)
      tr.setMeta('mayReplaceLink', true)
      return undefined
    }
  })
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
  renderMarkdown: renderRichMarkdownLink,
  addOptions() {
    return {
      ...this.parent!(),
      // Tiptap's linkOnPaste shares shouldAutoLink; the selection paste plugin below skips the GFM check.
      linkOnPaste: false,
      shouldAutoLink: (url) => isGfmAutolinkText(url) && shouldLinkUrl(url)
    }
  },
  addInputRules() {
    // Enable just the typing rule. The markdownLinks option also changes paste.
    const [rule] = Link.config.addInputRules!.call({
      ...this,
      options: { ...this.options, markdownLinks: true }
    })
    return [typedLinkRule(this.editor, this.type, rule)]
  },
  addProseMirrorPlugins() {
    const { editor, type } = this
    const { defaultProtocol, shouldAutoLink } = this.options
    let plainPaste = false
    return [
      ...[
        ...(this.parent?.() ?? []),
        createBareLinkSyncPlugin({ type, defaultProtocol, shouldAutoLink }),
        createCodeUrlPlugin({ type, defaultProtocol, shouldAutoLink })
      ].map(skipAutolinkAfterBulkPaste),
      createRichMarkdownLinkEdgePlugin(type),
      new Plugin({
        // Tiptap has already inserted the key. Reject only shortcuts that consume linked text.
        filterTransaction(tr, state) {
          if (!tr.getMeta('inputRule') || tr.getMeta('mayReplaceLink')) {
            return true
          }
          const { $from } = state.selection
          if (tr.steps.some((step) => step instanceof AddMarkStep && !step.mark.type.spec.code)) {
            const end = $from.parentOffset
            const before = $from.parent.textBetween(Math.max(0, end - MAX_TYPED_LINK), end)
            if (OPEN_DESTINATION.test(before)) {
              return false
            }
          }
          return tr.steps.every(
            (step, index) =>
              !(step instanceof ReplaceStep) ||
              step.from === step.to ||
              !tr.docs[index].rangeHasMark(step.from, step.to, type) ||
              isPartOfLinkAt($from, step, type) ||
              (/^(?:inline|block)Math$/.test(step.slice.content.firstChild?.type.name ?? '') &&
                linksOnlyUrls(tr.docs[index], step.from, step.to, type))
          )
        },
        props: {
          handleTextInput(view, from, to, text) {
            if (from === to && !view.composing && /^[*_~`]$/.test(text)) {
              typeOutsideLinkAtBlockStart(view, type)
            }
            return false
          }
        },
        // Closing **[label](url)** must not extend the link to the next key.
        appendTransaction(transactions, previous, state) {
          if (
            transactions.some((tr) => tr.getMeta('inputRule')) &&
            type.isInSet(state.storedMarks ?? []) &&
            !type.isInSet(previous.selection.$from.marks())
          ) {
            return state.tr.removeStoredMark(type)
          }
          return null
        }
      }),
      new Plugin({
        key: new PluginKey('richMarkdownLinkSelectionOnPaste'),
        props: {
          // ProseMirror ignores stored marks here, so text pasted after a typed link would join it.
          transformPasted: (slice, { state }, plain) => {
            plainPaste = plain
            const { storedMarks, selection } = state
            return plain &&
              storedMarks &&
              !type.isInSet(storedMarks) &&
              type.isInSet(selection.$from.marks())
              ? new Slice(withTextMarks(slice.content, storedMarks), slice.openStart, slice.openEnd)
              : slice
          },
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
            if (!link || !shouldLinkUrl(link.value)) {
              return false
            }
            // Plain text inherits the selection's marks, including its old destination.
            if (!plainPaste && hasExplicitLink(slice.content, type, link.href)) {
              // Omit uiEvent so Tiptap's paste rule cannot relink the label.
              view.dispatch(
                view.state.tr
                  .replaceSelection(slice)
                  .scrollIntoView()
                  .setMeta('paste', true)
                  .setMeta('preventAutolink', true)
              )
              return true
            }
            return editor.commands.setMark(type, { href: link.href })
          }
        }
      })
    ]
  },
  addPasteRules() {
    const rules = this.parent?.() ?? []
    for (const rule of rules) {
      const { handler } = rule
      rule.find = findBetweenProseTerminators(rule.find)
      // Autolink skips code too. A link would split the code around the url.
      rule.handler = (props) =>
        startsInCode(props.state, props.range.from) ? undefined : handler(props)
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
