import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { TspDocNode, TspDocumentView } from '../../../../../shared/tsp/tsp-document-contract'
import { readBoolean, spansToPlainText } from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspChildren } from './TspNodeView'
import { tspShellHasRows } from './TspShellElement'
import { TspToolApproval } from './TspToolApproval'
import { TspToolHead } from './TspToolHead'
import { useTspRenderContext } from './tsp-render-context'
import { readTspToolView, type TspToolPreview, type TspToolView } from './tsp-tool-props'
import { TspPreviewExpandedContext, useTspDisclosure } from './use-tsp-disclosure'

/** A folded body clamped to its first (`lines`) or last (`tail`) rows; fades only when it overflows. */
function ClampedBody({
  node,
  rows,
  fromEnd
}: {
  node: TspDocNode
  rows: number
  fromEnd: boolean
}): React.JSX.Element {
  const frameRef = useRef<HTMLDivElement>(null)
  const [overflows, setOverflows] = useState(false)
  useEffect(() => {
    const frame = frameRef.current
    const content = frame?.firstElementChild
    if (!frame || !content || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() =>
      setOverflows(content.scrollHeight > frame.clientHeight + 1)
    )
    observer.observe(content)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={frameRef}
      data-tsp-clamp={fromEnd ? 'tail' : 'lines'}
      style={{ maxHeight: `${rows * 1.5}em` }}
      className={cn(
        'flex flex-col overflow-hidden text-chat-code',
        fromEnd && 'justify-end',
        overflows &&
          (fromEnd
            ? '[mask-image:linear-gradient(to_top,black_calc(100%-2em),transparent)]'
            : '[mask-image:linear-gradient(to_bottom,black_calc(100%-2em),transparent)]')
      )}
    >
      <div className="flex min-w-0 shrink-0 flex-col gap-1.5">
        <TspChildren node={node} />
      </div>
    </div>
  )
}

function ToolBody({
  node,
  preview
}: {
  node: TspDocNode
  /** Set while folded: how much of the body still shows. */
  preview: TspToolPreview | undefined
}): React.JSX.Element | null {
  if (preview === 'none') {
    return null
  }
  if (preview !== undefined && preview !== 'children') {
    return 'tail' in preview ? (
      <ClampedBody node={node} rows={preview.tail} fromEnd />
    ) : (
      <ClampedBody node={node} rows={preview.lines} fromEnd={false} />
    )
  }
  return (
    <TspPreviewExpandedContext value={preview === undefined}>
      <div className="flex min-w-0 flex-col gap-1.5">
        <TspChildren node={node} />
      </div>
    </TspPreviewExpandedContext>
  )
}

// A command (`shell`) directly followed by its output (`ansi`) reads as one block: joined corners, the command's border as the divider.
const JOINED_RUN_CLASS =
  '[&_[data-tsp-kind=shell]:has(+[data-tsp-kind=ansi])]:rounded-b-none [&_[data-tsp-kind=shell]+[data-tsp-kind=ansi]]:rounded-t-none [&_[data-tsp-kind=shell]+[data-tsp-kind=ansi]]:border [&_[data-tsp-kind=shell]+[data-tsp-kind=ansi]]:border-t-0 [&_[data-tsp-kind=shell]+[data-tsp-kind=ansi]]:border-chat-code-border'

function frameClass(view: TspToolView): string {
  if (view.status === 'ask' || (view.ask && !view.approved)) {
    return 'border-status-warning-border'
  }
  return view.status === 'error' ? 'border-destructive/30' : 'border-chat-code-border'
}

/** Whether anything in `body` is cut by a clamp (its own or a child's preview), so unfolding would show more. */
function bodyIsClamped(body: HTMLElement): boolean {
  // Elements that clamp by dropping lines (not by overflow) mark themselves `data-tsp-clamped`.
  if (body.querySelector('[data-tsp-clamped]')) {
    return true
  }
  for (const element of [body, ...body.querySelectorAll<HTMLElement>('div, pre')]) {
    if (element.scrollHeight > element.clientHeight + 1) {
      const { overflowY } = getComputedStyle(element)
      if (overflowY === 'hidden' || overflowY === 'clip') {
        return true
      }
    }
  }
  return false
}

/** True while a folded body already shows everything: unfolding would change nothing, so the head offers no toggle. */
function useFoldedBodyFits(folded: boolean, body: HTMLElement | null): boolean {
  const [fits, setFits] = useState(false)
  useEffect(() => {
    if (!folded || !body || typeof ResizeObserver === 'undefined') {
      return
    }
    const measure = (): void => setFits(!bodyIsClamped(body))
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    for (const child of body.children) {
      observer.observe(child)
    }
    measure()
    return () => observer.disconnect()
  }, [folded, body])
  return folded && fits
}

/** `id`, its children and grandchildren (omp's `run` column): the nodes a command-drawing shell depends on. */
function shellWatchIds(document: TspDocumentView, id: string): string[] {
  const children = document.getNode(id)?.children ?? []
  return [id, ...children, ...children.flatMap((child) => document.getNode(child)?.children ?? [])]
}

function drawnNode(document: TspDocumentView, id: string): TspDocNode | undefined {
  const node = document.getNode(id)
  return node && readBoolean(node.props, 'hidden') !== true ? node : undefined
}

/** Whether a drawn child (or grandchild under a drawn child) is a `shell` that draws the command. */
function useHasShellChild(node: TspDocNode): boolean {
  const { document } = useTspRenderContext()
  // Descendant changes don't re-render the tool; listen to each candidate, re-wiring as the tree changes.
  const subscribe = useCallback(
    (listener: () => void) => {
      let unsubscribe: (() => void)[] = []
      let pending = false
      let closed = false
      const unwire = (): void => {
        for (const off of unsubscribe) {
          off()
        }
      }
      const wire = (): void => {
        unwire()
        unsubscribe = shellWatchIds(document, node.id).map((id) =>
          document.subscribeNode(id, onChange)
        )
      }
      // A frame notifies every changed node synchronously: re-wire and report once, after all of them.
      const onChange = (): void => {
        if (pending) {
          return
        }
        pending = true
        queueMicrotask(() => {
          pending = false
          if (!closed) {
            wire()
            listener()
          }
        })
      }
      wire()
      return () => {
        closed = true
        unwire()
      }
    },
    [document, node.id]
  )
  const drawsCommand = (id: string): boolean => {
    const shell = drawnNode(document, id)
    return shell?.kind === 'shell' && tspShellHasRows(shell.props)
  }
  return useSyncExternalStore(subscribe, () =>
    (document.getNode(node.id)?.children ?? []).some((id) => {
      const child = drawnNode(document, id)
      return child !== undefined && (drawsCommand(id) || child.children.some(drawsCommand))
    })
  )
}

/** One tool call: a head line, its body (folded to a preview when collapsed) and any permission ask. */
export function TspToolElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const view = useMemo(() => readTspToolView(node.props), [node.props])
  const [collapsed, toggle] = useTspDisclosure(node.id, view.collapsed)
  const folded = view.collapsible && collapsed
  const preview = folded ? (view.preview ?? 'none') : undefined
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const foldedFits = useFoldedBodyFits(folded && preview !== 'none', body)
  const hasShell = useHasShellChild(node)
  const showIntent =
    view.status === 'running' &&
    view.intent !== undefined &&
    view.intent !== spansToPlainText(view.target)
  const asking = view.ask !== undefined && view.approved === undefined
  const hasBody = node.children.length > 0 && preview !== 'none'
  const card = view.frame === 'card'
  const head = (
    <TspToolHead
      node={node}
      view={view}
      collapsed={collapsed}
      onToggle={view.collapsible && node.children.length > 0 && !foldedFits ? toggle : null}
      showCommand={
        view.command !== undefined &&
        view.command !== spansToPlainText(view.target) &&
        !(hasBody && hasShell)
      }
    />
  )
  const intent = showIntent ? (
    <div
      className={cn(
        'truncate pb-1 text-xs text-chat-foreground-faint',
        card ? 'pl-8 pr-2.5' : 'pl-7',
        'animate-pulse motion-reduce:animate-none'
      )}
    >
      {view.intent}
    </div>
  ) : null
  const approval =
    asking && view.ask ? (
      <TspToolApproval id={node.id} ask={view.ask} confirm={view.confirm} />
    ) : null

  if (!card) {
    return (
      <div
        data-tsp-id={node.id}
        data-tsp-kind="tool"
        data-tsp-status={view.status}
        className="min-w-0"
      >
        {head}
        {intent}
        {hasBody ? (
          <div ref={setBody} className={cn('ml-5 min-w-0 py-1 pl-1.5', JOINED_RUN_CLASS)}>
            <ToolBody node={node} preview={preview} />
          </div>
        ) : null}
        {approval ? (
          <div className="ml-5 overflow-hidden rounded-lg border border-status-warning-border [&>*]:border-t-0">
            {approval}
          </div>
        ) : null}
      </div>
    )
  }
  return (
    <div
      data-tsp-id={node.id}
      data-tsp-kind="tool"
      data-tsp-status={view.status}
      className={cn('min-w-0 overflow-hidden rounded-lg border', frameClass(view))}
    >
      <div className="px-1 py-0.5">{head}</div>
      {intent}
      {hasBody ? (
        <div
          ref={setBody}
          className={cn('min-w-0 border-t border-chat-code-border px-2.5 py-2', JOINED_RUN_CLASS)}
        >
          <ToolBody node={node} preview={preview} />
        </div>
      ) : null}
      {approval}
    </div>
  )
}
