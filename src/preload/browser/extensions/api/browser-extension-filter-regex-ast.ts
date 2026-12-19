/** AST the RE2 filter-regex parser produces and the NFA compiler consumes. */

import type { CharTest } from './browser-extension-filter-regex-classes'

export type FilterRegexAssertion =
  | 'textStart'
  | 'textEnd'
  | 'lineStart'
  | 'lineEnd'
  | 'wordBoundary'
  | 'notWordBoundary'

export type FilterRegexNode =
  | { kind: 'empty' }
  | { kind: 'literal'; codePoint: number }
  | { kind: 'test'; test: CharTest; cost?: number }
  | { kind: 'assert'; assertion: FilterRegexAssertion }
  | { kind: 'concat'; nodes: FilterRegexNode[] }
  | { kind: 'alternate'; nodes: FilterRegexNode[] }
  | { kind: 'repeat'; node: FilterRegexNode; min: number; max: number }
