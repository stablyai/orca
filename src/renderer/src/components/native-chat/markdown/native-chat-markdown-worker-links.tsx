// In an agent's message, a worker its chat started opens from its name: an exact title, or the
// `[words](dispatch:<id>)` the orchestration guide asks for. A worker the chat doesn't list stays words.
import type { ComponentPropsWithoutRef, ElementType } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { workerReferenceDispatchId } from '#shared/orchestration/workers/worker-reference'
import type { NativeChatWorkerName } from '../native-chat-workers-context'
import { NativeChatWorkerLink } from './NativeChatWorkerLink'

// Hast property sanitize must let through to the span renderer.
const WORKER_PROPERTY = 'dataOrcaWorker'
const SKIPPED = new Set(['code', 'inlineCode', 'linkReference', 'html', 'math', 'inlineMath'])
// A one-word title ("Review") also turns up as an ordinary word.
const DISTINCT_TITLE = /\S\s+\S/
const WORD = /[\p{L}\p{N}_]/u

type MarkdownNode = {
  type: string
  url?: string
  value?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

const workerData = (dispatchId: string): MarkdownNode['data'] => ({
  hName: 'span',
  hProperties: { [WORKER_PROPERTY]: dispatchId }
})

function nextName(
  text: string,
  from: number,
  names: readonly NativeChatWorkerName[]
): { start: number; name: NativeChatWorkerName } | null {
  let found: { start: number; name: NativeChatWorkerName } | null = null
  for (const name of names) {
    let start = text.indexOf(name.title, from)
    while (
      start !== -1 &&
      (WORD.test(text[start - 1] ?? '') || WORD.test(text[start + name.title.length] ?? ''))
    ) {
      start = text.indexOf(name.title, start + 1)
    }
    if (start !== -1 && (!found || start < found.start)) {
      found = { start, name }
    }
  }
  return found
}

function splitNames(text: string, names: readonly NativeChatWorkerName[]): MarkdownNode[] {
  const nodes: MarkdownNode[] = []
  let cursor = 0
  for (let hit = nextName(text, 0, names); hit; hit = nextName(text, cursor, names)) {
    if (hit.start > cursor) {
      nodes.push({ type: 'text', value: text.slice(cursor, hit.start) })
    }
    const { title, dispatchId } = hit.name
    nodes.push({ type: 'text', value: title, data: workerData(dispatchId) })
    cursor = hit.start + title.length
  }
  if (cursor < text.length) {
    nodes.push({ type: 'text', value: text.slice(cursor) })
  }
  return nodes
}

function markWorkers(node: MarkdownNode, names: readonly NativeChatWorkerName[]): void {
  if (SKIPPED.has(node.type) || !node.children) {
    return
  }
  node.children = node.children.flatMap((child) => {
    if (child.type === 'link') {
      const dispatchId = workerReferenceDispatchId(child.url)
      if (dispatchId) {
        child.data = workerData(dispatchId)
      }
      return [child]
    }
    if (child.type === 'text' && child.value && !child.data) {
      return splitNames(child.value, names)
    }
    markWorkers(child, names)
    return [child]
  })
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Worker links; `span` draws every other span (item links, mentions, visuals). */
export function createNativeChatWorkerLinkExtension(
  names: readonly NativeChatWorkerName[],
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  // Longest first, so a title that starts another never cuts it short; the sort keeps newest first.
  const linked = names
    .filter(({ title }) => DISTINCT_TITLE.test(title))
    .sort((left, right) => right.title.length - left.title.length)
  function WorkerSpan({
    'data-orca-worker': dispatchId,
    ...props
  }: SpanProps & { 'data-orca-worker'?: string }): React.JSX.Element {
    return dispatchId ? (
      <NativeChatWorkerLink dispatchId={dispatchId}>{props.children}</NativeChatWorkerLink>
    ) : (
      <Span {...props} />
    )
  }
  return {
    remarkPlugins: [() => (tree: MarkdownNode) => markWorkers(tree, linked)],
    sanitizeAttributes: { span: [WORKER_PROPERTY] },
    components: { span: WorkerSpan }
  }
}
