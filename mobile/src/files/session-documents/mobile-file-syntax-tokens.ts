import type { MobileSyntaxTokenKind } from './mobile-file-syntax'

// Static priority map avoids allocating filter/map/Set/9 candidate arrays on every highlighted token.
const TOKEN_PRIORITY: ReadonlyMap<string, { priority: number; kind: MobileSyntaxTokenKind }> =
  new Map(
    (
      [
        [0, 'plain', ['subst']],
        [1, 'comment', ['comment', 'quote']],
        [2, 'keyword', ['keyword', 'doctag', 'template-tag', 'language_']],
        [3, 'tag', ['name', 'selector-tag', 'selector-pseudo', 'attr']],
        [4, 'string', ['string', 'regexp', 'symbol', 'bullet']],
        [5, 'number', ['number', 'literal', 'attribute', 'selector-class', 'selector-id']],
        [6, 'type', ['type', 'built_in']],
        [7, 'function', ['title', 'function']],
        [8, 'variable', ['variable', 'template-variable']],
        [9, 'meta', ['meta', 'section']]
      ] as const
    ).flatMap(([priority, kind, names]) => names.map((name) => [name, { priority, kind }] as const))
  )

export function tokenKindForClasses(className: unknown): MobileSyntaxTokenKind | null {
  let bestPriority = 99
  let bestKind: MobileSyntaxTokenKind | null = null
  const inspect = (raw: string): void => {
    const key = raw.startsWith('hljs-') ? raw.slice(5) : raw
    const match = TOKEN_PRIORITY.get(key)
    if (match && match.priority < bestPriority) {
      bestPriority = match.priority
      bestKind = match.kind
    }
  }
  if (Array.isArray(className)) {
    for (let index = 0; index < className.length; index += 1) {
      const value = className[index]
      if (typeof value === 'string') {
        inspect(value)
      }
    }
  } else if (typeof className === 'string') {
    let start = 0
    for (let index = 0; index <= className.length; index += 1) {
      const ch = index < className.length ? className.charCodeAt(index) : 32
      if (ch <= 32) {
        if (index > start) {
          inspect(className.slice(start, index))
        }
        start = index + 1
      }
    }
  }
  return bestKind
}
