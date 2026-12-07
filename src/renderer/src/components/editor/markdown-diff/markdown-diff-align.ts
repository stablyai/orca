import type { Element, RootContent } from 'hast'
import { getMarkdownPreviewTreeText } from '../markdown-preview/render-tree/markdown-preview-tree-content'

export type ParsedMarkdownDiffBlock = {
  index: number
  node: RootContent
  fingerprint: string
  tag: string
  tokens: Set<string>
}

export type AlignedHunkEntry =
  | { kind: 'modified'; left: ParsedMarkdownDiffBlock; right: ParsedMarkdownDiffBlock }
  | { kind: 'removed'; left: ParsedMarkdownDiffBlock }
  | { kind: 'added'; right: ParsedMarkdownDiffBlock }

const MAX_SIMILARITY_HUNK_SIZE = 40
const MIN_PAIR_SIMILARITY = 0.25
const SEMANTIC_ATTR_KEYS = [
  'href',
  'src',
  'alt',
  'title',
  'checked',
  'type',
  'align',
  'start',
  'open',
  'dataCallout',
  'dataOrcaToggle',
  'className'
] as const

function serializeElementProps(node: Element): string {
  const parts: string[] = []
  for (const key of SEMANTIC_ATTR_KEYS) {
    const val = node.properties[key]
    if (val === undefined || val === null || val === false) {
      continue
    }
    const normalized = Array.isArray(val) ? val.map(String).join(' ') : String(val)
    if (normalized.length > 0) {
      parts.push(`${key}=${normalized}`)
    }
  }
  return parts.join(';')
}

/** Deterministic structural+text key ignoring slug ids so heading renumbering causes no false diffs. */
export function fingerprintMarkdownBlock(node: RootContent): string {
  if (node.type === 'text') {
    return `T:${node.value}`
  }
  if (node.type !== 'element') {
    return `O:${node.type}`
  }
  const attrs = serializeElementProps(node)
  const children = node.children.map((child) => fingerprintMarkdownBlock(child)).join(',')
  return `<${node.tagName}${attrs ? `[${attrs}]` : ''}>(${children})`
}

function tokenizeText(text: string): Set<string> {
  const tokens = new Set<string>()
  for (const match of text.toLowerCase().matchAll(/[\p{L}\p{N}_]+/gu)) {
    tokens.add(match[0])
  }
  return tokens
}

export function toParsedMarkdownDiffBlocks(nodes: RootContent[]): ParsedMarkdownDiffBlock[] {
  return nodes.map((node, index) => ({
    index,
    node,
    fingerprint: fingerprintMarkdownBlock(node),
    tag: node.type === 'element' ? node.tagName : node.type,
    tokens: tokenizeText(getMarkdownPreviewTreeText(node))
  }))
}

function blockSimilarity(left: ParsedMarkdownDiffBlock, right: ParsedMarkdownDiffBlock): number {
  const tagBonus = left.tag === right.tag ? 0.2 : 0
  if (left.tokens.size === 0 && right.tokens.size === 0) {
    return left.tag === right.tag ? 0.8 : 0
  }
  let shared = 0
  for (const token of left.tokens) {
    if (right.tokens.has(token)) {
      shared += 1
    }
  }
  const dice = (2 * shared) / (left.tokens.size + right.tokens.size)
  return Math.min(1, dice * 0.8 + tagBonus)
}

export function alignChangedMarkdownHunk(
  removed: ParsedMarkdownDiffBlock[],
  added: ParsedMarkdownDiffBlock[]
): AlignedHunkEntry[] {
  if (removed.length === 1 && added.length === 1) {
    return [{ kind: 'modified', left: removed[0], right: added[0] }]
  }
  if (removed.length > MAX_SIMILARITY_HUNK_SIZE || added.length > MAX_SIMILARITY_HUNK_SIZE) {
    const entries: AlignedHunkEntry[] = []
    const shared = Math.min(removed.length, added.length)
    for (let i = 0; i < shared; i++) {
      entries.push({ kind: 'modified', left: removed[i], right: added[i] })
    }
    for (let i = shared; i < removed.length; i++) {
      entries.push({ kind: 'removed', left: removed[i] })
    }
    for (let i = shared; i < added.length; i++) {
      entries.push({ kind: 'added', right: added[i] })
    }
    return entries
  }

  // Ordered sequence alignment (DP) pairs similar blocks while preserving reading order.
  const rLen = removed.length
  const aLen = added.length
  const dp: number[][] = Array.from({ length: rLen + 1 }, () =>
    Array.from({ length: aLen + 1 }, () => 0)
  )
  const scores: number[][] = Array.from({ length: rLen }, (_, r) =>
    Array.from({ length: aLen }, (_, a) => blockSimilarity(removed[r], added[a]))
  )

  for (let r = rLen - 1; r >= 0; r--) {
    for (let a = aLen - 1; a >= 0; a--) {
      const bestSkip = Math.max(dp[r + 1][a], dp[r][a + 1])
      const score = scores[r][a]
      const matchScore = score >= MIN_PAIR_SIMILARITY ? score + dp[r + 1][a + 1] : -1
      dp[r][a] = Math.max(bestSkip, matchScore)
    }
  }

  const entries: AlignedHunkEntry[] = []
  let r = 0
  let a = 0
  while (r < rLen || a < aLen) {
    if (
      r < rLen &&
      a < aLen &&
      scores[r][a] >= MIN_PAIR_SIMILARITY &&
      Math.abs(dp[r][a] - (scores[r][a] + dp[r + 1][a + 1])) < 1e-9
    ) {
      entries.push({ kind: 'modified', left: removed[r], right: added[a] })
      r += 1
      a += 1
    } else if (r < rLen && (a >= aLen || dp[r + 1][a] >= dp[r][a + 1])) {
      entries.push({ kind: 'removed', left: removed[r] })
      r += 1
    } else {
      entries.push({ kind: 'added', right: added[a] })
      a += 1
    }
  }
  return entries
}
