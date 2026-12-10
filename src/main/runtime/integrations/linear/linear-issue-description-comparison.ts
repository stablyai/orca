import type { Link, Nodes, PhrasingContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

// Why singleTilde off: Linear stores a lone `~` as `\~`, so `~240` must stay text, not strikethrough.
const markdown = unified().use(remarkParse).use(remarkGfm, { singleTilde: false })

// Why spread: Linear adds a blank line before nested lists, which only flips list looseness.
const IGNORED_FIELDS = new Set(['type', 'children', 'position', 'data', 'spread'])
const TEXT_MARKS = new Set(['strong', 'emphasis', 'delete'])

type InlineRun = { marks: string; text: string } | { marks: string; atom: unknown[] } | '\n' | ' '

// Why: Linear re-serializes the Markdown, so confirm a save on the parsed tree, not the source.
export function linearIssueDescriptionMarkdownKey(description: string): string {
  return JSON.stringify(
    nodeKey(markdown.parse(description.normalize('NFC').replace(/\r\n?/g, '\n')))
  )
}

// Why: skipping a write must not drop whitespace edits; only `-`/`*` bullets and `1\.` normalize.
export function linearIssueDescriptionSourceKey(description: string): string {
  const replacements = new Map<number, string>()
  const structure: string[] = []
  const pending: Nodes[] = [markdown.parse(description)]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) {
      continue
    }
    structure.push(`${node.type}:${'children' in node ? node.children.length : 0}`)
    if (node.type === 'list' && !node.ordered) {
      for (const item of node.children) {
        const offset = item.position?.start.offset
        if (offset === undefined) {
          continue
        }
        const source = description.slice(offset, item.position?.end.offset)
        if (!/^[-*] (?=\S)/.test(source)) {
          continue
        }
        replacements.set(offset, '*')
        const taskNumber = /^[-*] \[[ xX]\] \d+(\\)\.(?=\s)/.exec(source)
        if (item.checked !== null && item.checked !== undefined && taskNumber) {
          replacements.set(offset + taskNumber[0].length - 2, '')
        }
      }
    }
    if ('children' in node) {
      pending.push(...node.children)
    }
  }
  // Preserve block structure too: changing list markers can join or separate adjacent lists.
  return JSON.stringify([
    description.replace(/[-*\\]/g, (character, offset) => replacements.get(offset) ?? character),
    structure
  ])
}

function nodeKey(node: Nodes): unknown[] {
  // Why: Linear stores an issue key alone on a line or list item as a block-level `<issue />`.
  const mention = node.type === 'html' ? linearIssueMentionLabel(node.value) : undefined
  if (mention !== undefined) {
    return nodeKey({ type: 'paragraph', children: [{ type: 'text', value: mention }] })
  }
  const key: unknown[] = [node.type, ...nodeFields(node)]
  if (!('children' in node)) {
    return key
  }
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
    key.push(inlineRuns(node.children))
  } else {
    key.push(node.children.map(nodeKey))
  }
  return key
}

function nodeFields(node: Nodes): [string, unknown][] {
  return Object.entries(node)
    .filter(([field]) => !IGNORED_FIELDS.has(field))
    .sort(([a], [b]) => a.localeCompare(b))
}

function inlineRuns(children: PhrasingContent[]): InlineRun[] {
  const runs: InlineRun[] = []
  collectInline(children, [], runs)
  while (typeof runs.at(-1) === 'string') {
    runs.pop()
  }
  return runs
}

function collectInline(children: PhrasingContent[], marks: string[], runs: InlineRun[]): void {
  const markKey = JSON.stringify(marks)
  for (const child of children) {
    const mention = child.type === 'html' ? linearIssueMentionLabel(child.value) : undefined
    if (child.type === 'text') {
      pushText(child.value, markKey, runs)
    } else if (mention !== undefined) {
      pushText(mention, markKey, runs)
    } else if (child.type === 'link' && isAutolink(child)) {
      collectInline(child.children, marks, runs)
    } else if ('children' in child) {
      const mark = TEXT_MARKS.has(child.type)
        ? child.type
        : JSON.stringify([child.type, ...nodeFields(child)])
      collectInline(child.children, [...marks, mark].sort(), runs)
    } else if (child.type === 'inlineCode') {
      // Why: Linear cannot keep bold, italics or strikethrough on inline code; a link still counts.
      const linkMarks = marks.filter((mark) => !TEXT_MARKS.has(mark))
      runs.push({ marks: JSON.stringify(linkMarks), atom: nodeKey(child) })
    } else {
      runs.push({ marks: markKey, atom: nodeKey(child) })
    }
  }
}

function pushText(value: string, marks: string, runs: InlineRun[]): void {
  for (const part of value.split(/([ \t\n]+)/)) {
    if (!part) {
      continue
    }
    const last = runs.at(-1)
    if (/^[ \t\n]/.test(part)) {
      // Why: whitespace carries no marks; Linear moves it out of bold when splitting around code.
      const separator = part.includes('\n') ? '\n' : ' '
      if (last === ' ') {
        runs[runs.length - 1] = separator
      } else if (last !== undefined && last !== '\n') {
        runs.push(separator)
      }
    } else if (typeof last === 'object' && 'text' in last && last.marks === marks) {
      last.text += part
    } else {
      runs.push({ marks, text: part })
    }
  }
}

// Why no single regex: `[^>]*label="..."[^>]*` backtracks quadratically on a long stored tag.
function linearIssueMentionLabel(value: string): string | undefined {
  if (
    !/^<issue\s/.test(value) ||
    value.indexOf('>') !== value.length - 1 ||
    !value.endsWith('/>')
  ) {
    return undefined
  }
  return /\slabel="([^"]+)"/.exec(value)?.[1]
}

/** A link Linear writes for a bare URL, domain or email: its text is the target minus the scheme. */
function isAutolink(link: Link): boolean {
  const [only, ...rest] = link.children
  if (rest.length > 0 || only?.type !== 'text' || link.title) {
    return false
  }
  const text = only.value
  return (
    (link.url === text && /^[a-z][a-z\d+.-]*:/i.test(text)) ||
    (text.includes('.') && (link.url === `http://${text}` || link.url === `mailto:${text}`))
  )
}
