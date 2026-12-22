// `card` and `section`: framed or titled groups whose fold state the program owns (a head click sends `toggle`).
import { Ban, Check, ChevronDown, ChevronRight, Circle, CircleX } from 'lucide-react'
import { useCallback, useSyncExternalStore } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readString,
  readText,
  readTone,
  type TspSpan
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { NativeChatUserBubble } from '@/components/native-chat/messages/rows/NativeChatUserBubble'
import type { TspElementMap } from './tsp-element-types'
import { TspChildren, TspNodeView } from './TspNodeView'
import { TspRichText } from './TspRichText'
import { TspNamedIcon } from './tsp-named-icon'
import { keepTerminalFocus } from './tsp-click-action'
import { tspComposerPartClass } from './tsp-composer-part-classes'
import { tspChatPart } from './tsp-layout-styles'
import { useTspRenderContext } from './tsp-render-context'
import { useTspDisclosure } from './use-tsp-disclosure'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

const CARD_STATUSES = ['pending', 'running', 'done', 'error', 'cancelled'] as const
type TspCardStatus = (typeof CARD_STATUSES)[number]

function CardStatusIcon({ status }: { status: TspCardStatus }): React.JSX.Element {
  switch (status) {
    case 'running':
      return (
        <span className="text-chat-foreground-faint">
          <LoadingSpinner className="size-3.5" />
        </span>
      )
    case 'done':
      return <Check aria-hidden className="size-3.5 text-status-success" />
    case 'error':
      return <CircleX aria-hidden className="size-3.5 text-destructive" />
    case 'cancelled':
      return <Ban aria-hidden className="size-3.5 text-chat-foreground-faint" />
    case 'pending':
      return <Circle aria-hidden className="size-3.5 text-chat-foreground-faint" />
  }
}

function formatTook(ms: number): string {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}m`
}

/** Fold state: a head click flips it at once and sends `toggle`; a new `collapsed` from the program wins. */
function useFold(node: TspDocNode): { foldable: boolean; folded: boolean; toggle: () => void } {
  const foldable = readBoolean(node.props, 'collapsible') === true
  const [collapsed, toggle] = useTspDisclosure(
    node.id,
    readBoolean(node.props, 'collapsed') === true
  )
  return { foldable, folded: foldable && collapsed, toggle }
}

function FoldHead({
  foldable,
  folded,
  onToggle,
  className,
  children
}: {
  foldable: boolean
  folded: boolean
  onToggle: () => void
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  if (!foldable) {
    return <div className={cn('flex min-w-0 items-center gap-1.5', className)}>{children}</div>
  }
  const Chevron = folded ? ChevronRight : ChevronDown
  return (
    <button
      type="button"
      aria-expanded={!folded}
      onMouseDown={keepTerminalFocus}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
      className={cn(
        'flex min-w-0 items-center gap-1.5 rounded-md text-left transition-colors hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className
      )}
    >
      <Chevron aria-hidden className="size-3.5 shrink-0 text-chat-foreground-faint" />
      {children}
    </button>
  )
}

/** A folded body still shows its first `preview.lines` lines. */
function previewLines(node: TspDocNode): number | undefined {
  const preview = readRecord(node.props, 'preview')
  return preview ? readNumber(preview, 'lines') : undefined
}

function FoldBody({
  node,
  folded,
  className
}: {
  node: TspDocNode
  folded: boolean
  className?: string
}): React.JSX.Element | null {
  const lines = folded ? previewLines(node) : undefined
  if (node.children.length === 0 || (folded && !lines)) {
    return null
  }
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1.5',
        lines && 'overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]',
        className
      )}
      style={lines ? { maxHeight: `${lines}lh` } : undefined}
    >
      <TspChildren node={node} />
    </div>
  )
}

function headSpans(node: TspDocNode): readonly TspSpan[] {
  return readText(node.props, 'head')
}

/** One `1`/`0` per child: whether its role is a tools row; re-read whenever any child changes. */
function useToolsRoleFlags(children: readonly string[]): string {
  const { document } = useTspRenderContext()
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribes = children.map((id) => document.subscribeNode(id, listener))
      return () => unsubscribes.forEach((unsubscribe) => unsubscribe())
    },
    [document, children]
  )
  return useSyncExternalStore(subscribe, () =>
    children
      .map((id) => {
        const role = document.getNode(id)?.props.role
        return typeof role === 'string' && role.endsWith('.tools') ? '1' : '0'
      })
      .join('')
  )
}

/** The user's prompt: a bubble on the right, its tools row revealed under it on hover. */
function TspPromptCard({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const toolsFlags = useToolsRoleFlags(node.children)
  const tools = node.children.filter((_, index) => toolsFlags[index] === '1')
  const body = node.children.filter((_, index) => toolsFlags[index] !== '1')
  const synthetic = readTone(node.props) === 'muted'
  const head = headSpans(node)
  return (
    <div
      {...tspBoxDomProps(box)}
      data-tsp-chat-part="prompt"
      className="group/prompt relative flex min-w-0 flex-col items-end"
    >
      <NativeChatUserBubble
        className={cn(
          'flex flex-col gap-1.5 select-text',
          synthetic && 'text-chat-foreground-faint'
        )}
      >
        {head.length > 0 ? <TspRichText spans={head} className="text-xs" /> : null}
        {body.map((id) => (
          <TspNodeView key={id} id={id} />
        ))}
      </NativeChatUserBubble>
      {tools.length > 0 ? (
        // Overlays the space under the bubble so hidden tools reserve no height.
        <div className="pointer-events-none absolute top-full right-0 z-10 flex h-6 items-center text-xs text-chat-foreground-faint opacity-0 transition-opacity group-hover/prompt:pointer-events-auto group-hover/prompt:opacity-100 group-focus-within/prompt:pointer-events-auto group-focus-within/prompt:opacity-100 motion-reduce:transition-none">
          {tools.map((id) => (
            <TspNodeView key={id} id={id} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function TspCardElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const part = tspChatPart(node)
  if (part === 'prompt') {
    return <TspPromptCard node={node} />
  }
  return <TspFramedCard node={node} welcome={part === 'welcome'} />
}

function TspFramedCard({
  node,
  welcome
}: {
  node: TspDocNode
  welcome: boolean
}): React.JSX.Element {
  const box = useTspBoxProps(node)
  const { foldable, folded, toggle } = useFold(node)
  const head = headSpans(node)
  const meta = readText(node.props, 'meta')
  const icon = readString(node.props, 'icon')
  const status = readEnum(node.props, 'status', CARD_STATUSES)
  const tone = readTone(node.props)
  const bare = readString(node.props, 'variant') === 'bare'
  // A foldable card keeps its head even when empty: it is the only way to unfold it.
  const hasHead =
    foldable || head.length > 0 || meta.length > 0 || icon !== undefined || status !== undefined
  return (
    <section
      {...tspBoxDomProps(box)}
      data-tsp-chat-part={welcome ? 'welcome' : undefined}
      data-selected={readBoolean(node.props, 'selected') === true ? '' : undefined}
      className={cn(
        'flex min-w-0 flex-col gap-2 text-sm',
        !bare && 'rounded-lg border border-border bg-card px-3 py-2.5 text-card-foreground',
        welcome && 'gap-3 rounded-xl border-chat-code-border bg-chat-code-surface px-4 py-3.5',
        readBoolean(node.props, 'inset') === true && !bare && 'ml-6',
        tone === 'error' && !bare && 'border-destructive/50',
        tone === 'warning' && !bare && 'border-status-warning-border',
        'data-[selected]:ring-2 data-[selected]:ring-ring',
        box.clickable && 'cursor-pointer hover:bg-accent/20',
        tspComposerPartClass(node)
      )}
    >
      {hasHead ? (
        <FoldHead foldable={foldable} folded={folded} onToggle={toggle} className="w-full">
          {icon ? <TspNamedIcon name={icon} className="text-chat-foreground-faint" /> : null}
          {head.length > 0 ? (
            <TspRichText spans={head} className="min-w-0 truncate font-medium" />
          ) : null}
          {meta.length > 0 ? (
            <TspRichText spans={meta} className="min-w-0 truncate text-xs text-muted-foreground" />
          ) : null}
          {status ? (
            <span className="ml-auto flex shrink-0 items-center">
              <CardStatusIcon status={status} />
            </span>
          ) : null}
        </FoldHead>
      ) : null}
      <FoldBody node={node} folded={folded} />
    </section>
  )
}

function TspSectionElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const { foldable, folded, toggle } = useFold(node)
  const thought = tspChatPart(node) === 'thought'
  const head = headSpans(node)
  const took = readNumber(node.props, 'took')
  return (
    <div
      {...tspBoxDomProps(box)}
      data-tsp-chat-part={thought ? 'thought' : undefined}
      className={cn(
        'flex min-w-0 flex-col gap-1.5',
        thought && 'text-sm text-chat-foreground-faint',
        tspComposerPartClass(node)
      )}
    >
      {head.length > 0 || foldable ? (
        <FoldHead
          foldable={foldable}
          folded={folded}
          onToggle={toggle}
          className={cn(
            'self-start',
            thought ? 'text-sm' : 'text-xs font-semibold text-chat-foreground-strong'
          )}
        >
          {head.length > 0 ? <TspRichText spans={head} className="min-w-0 truncate" /> : null}
          {took !== undefined ? (
            <span className="shrink-0 text-xs tabular-nums text-chat-foreground-faint">
              {formatTook(took)}
            </span>
          ) : null}
        </FoldHead>
      ) : null}
      <FoldBody
        node={node}
        folded={folded}
        className={cn(thought && 'border-l border-border pl-3')}
      />
    </div>
  )
}

export const TSP_CARD_ELEMENTS: TspElementMap = {
  card: TspCardElement,
  section: TspSectionElement
}
