import type { DomTextSearchScope } from '@/lib/text-search/dom-text-search-highlights'

/** Row chrome and KaTeX hidden MathML: marked, so find counts only visible text. */
const SKIPPED_TEXT_SELECTOR = '.sr-only, [hidden], [data-native-chat-find-skip], .katex-mathml'
/** A streamed reply's text node while its words fade in: each new word is its own element. */
const WORD_GROUP_SELECTOR = '[data-word-group]'

export function isNativeChatFindTextGrowth(record: MutationRecord): boolean {
  return (
    record.type === 'characterData' ||
    (record.type === 'childList' &&
      record.target instanceof Element &&
      record.target.matches(WORD_GROUP_SELECTOR))
  )
}

export function nodeHoldsNativeChatFindMatch(node: Node, matchNodes: ReadonlySet<Node>): boolean {
  return (
    matchNodes.has(node) ||
    Array.from(node.childNodes).some((child) => nodeHoldsNativeChatFindMatch(child, matchNodes))
  )
}

export function nativeChatFindVisibleTextScope(reuse: Range[]): DomTextSearchScope {
  const rejected = new Map<HTMLElement, boolean>()
  return {
    rejectElement: (element) => {
      let reject = rejected.get(element)
      if (reject === undefined) {
        reject =
          element.closest(SKIPPED_TEXT_SELECTOR) !== null ||
          (typeof element.checkVisibility === 'function' &&
            !element.checkVisibility({ visibilityProperty: true }))
        rejected.set(element, reject)
      }
      return reject
    },
    // Highlighted code and fading reply words split text into spans; match across them.
    joinedTextSelector: `code, ${WORD_GROUP_SELECTOR}`,
    reuse
  }
}
