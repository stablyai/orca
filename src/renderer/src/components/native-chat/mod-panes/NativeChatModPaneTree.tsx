import { createContext, useContext, useState, type ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatLinkClick } from '../links/actions/native-chat-link-click-context'
import type {
  ModPaneInline,
  ModPaneNode
} from '../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { modPaneMarkdownUrlTransform } from '../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-inlines'
import { boxClasses, boxStyle, lineClamp, textClasses, textColors } from './mod-pane-tree-style'
import { modHotkeyAttributes } from './native-chat-mod-hotkey'
import { NativeChatModClient } from './clients/NativeChatModClient'
import { NativeChatModSvg } from './NativeChatModSvg'
import { ModPaneField, ModPaneSelect, type ModPaneAct } from './NativeChatModPaneFields'

function ModPaneLink({
  href,
  children
}: {
  href: string | null
  children: React.ReactNode
}): React.JSX.Element {
  const onLinkClick = useNativeChatLinkClick()
  if (href === null) {
    return <span>{children}</span>
  }
  return (
    <a
      href={href}
      className="text-(--chat-link) underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={(event) => {
        event.preventDefault()
        // The chat's own link handler: Orca's browser or the system one, as the person chose.
        onLinkClick?.(event, href)
      }}
    >
      {children}
    </a>
  )
}

function ModPaneInlines({ inlines }: { inlines: ModPaneInline[] }): React.JSX.Element {
  return (
    <>
      {inlines.map((inline) => {
        if (inline.kind === 'string') {
          return <span key={inline.id}>{inline.text}</span>
        }
        if (inline.kind === 'link') {
          return (
            <ModPaneLink key={inline.id} href={inline.href}>
              <ModPaneInlines inlines={inline.children} />
            </ModPaneLink>
          )
        }
        return (
          <span
            key={inline.id}
            className={textClasses(inline.style)}
            style={textColors(inline.style)}
          >
            <ModPaneInlines inlines={inline.children} />
          </span>
        )
      })}
    </>
  )
}

const BUTTON_VARIANTS = {
  default: 'outline',
  primary: 'default',
  secondary: 'secondary',
  plain: 'ghost',
  dismiss: 'ghost'
} as const

/** Orca's own drawing of a chat site, for the tree's `engine` node. */
export const ModSiteEngineContext = createContext<ReactNode>(null)

/** Set where a site shares a line of Orca's own small text. */
export const ModSiteCompactContext = createContext(false)

function ModSiteEngine(): React.JSX.Element {
  return <div className="min-w-0 flex-auto">{useContext(ModSiteEngineContext)}</div>
}

// Whether the pointer is over the nearest keyed box, which reveals what is drawn on hover.
const ModPaneHoverContext = createContext(false)

/** Inside a part hover has yet to reveal. */
export const ModPaneUnrevealedContext = createContext(false)

// A picture's clocks start at its first paint, so what hover reveals is painted from the start:
// see-through, as wide as it likes (no width, no paint), and too small to take room or scroll.
const UNREVEALED = 'absolute top-0 left-0 w-max origin-top-left scale-[0.01] opacity-0'

function ModPaneBox({
  node,
  paneId,
  act
}: {
  node: Extract<ModPaneNode, { kind: 'box' }>
  paneId: string
  act: ModPaneAct
}): React.JSX.Element | null {
  const scopeHovered = useContext(ModPaneHoverContext)
  const [hovered, setHovered] = useState(false)
  const { layout } = node
  const unrevealed = node.onHover && !scopeHovered
  const concealed = useContext(ModPaneUnrevealedContext) || unrevealed
  const keyed = node.key !== null
  return (
    <ModPaneHoverContext value={keyed ? hovered : scopeHovered}>
      <div
        className={cn(
          'relative flex min-w-0',
          node.onHover && 'transition-opacity duration-120 motion-reduce:transition-none',
          unrevealed && UNREVEALED,
          boxClasses(layout),
          layout.clips && 'overflow-hidden',
          layout.scrollsX && 'scrollbar-sleek overflow-x-auto',
          layout.mono && 'font-mono',
          // A crowded row folds in a narrow chat rather than scrolling sideways.
          layout.wrap === null && layout.direction.startsWith('row') && '@max-sm/mod-band:flex-wrap'
        )}
        style={boxStyle(layout)}
        data-native-chat-mod-keyed={keyed ? '' : undefined}
        inert={unrevealed}
        onPointerEnter={keyed ? () => setHovered(true) : undefined}
        onPointerLeave={keyed ? () => setHovered(false) : undefined}
      >
        <ModPaneUnrevealedContext value={concealed}>
          <ModPaneChildren nodes={node.children} paneId={paneId} act={act} />
        </ModPaneUnrevealedContext>
      </div>
    </ModPaneHoverContext>
  )
}

export function ModPaneUnsupported({ element }: { element: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      title={element}
      className="w-fit max-w-full truncate rounded-md border border-dashed border-border px-1.5 text-2xs text-chat-foreground-faint"
    >
      {t('components.native-chat.modPanes.unsupported', "Orca can't show this part yet")}
    </span>
  )
}

function ModPaneNodeView({
  node,
  paneId,
  act
}: {
  node: ModPaneNode
  paneId: string
  act: ModPaneAct
}): React.JSX.Element {
  const compact = useContext(ModSiteCompactContext)
  switch (node.kind) {
    case 'box':
      return <ModPaneBox node={node} paneId={paneId} act={act} />
    case 'text':
      return (
        <div
          className={cn(
            'max-w-full break-words whitespace-pre-wrap',
            // In a tight row words wrap whole; only text that truncates gives up more.
            node.style.truncate ? 'min-w-0' : 'min-w-min',
            compact ? 'text-2xs' : 'text-sm',
            node.style.color === null && 'text-chat-foreground',
            textClasses(node.style)
          )}
          style={{ ...textColors(node.style), ...lineClamp(node.style) }}
        >
          <ModPaneInlines inlines={node.children} />
        </div>
      )
    case 'button':
      return (
        <Button
          type="button"
          // A dim Button is a secondary control: muted until the pointer or focus is on it.
          variant={node.dim ? 'ghost-muted' : BUTTON_VARIANTS[node.variant]}
          size={compact ? 'xs-compact' : node.variant === 'plain' ? 'xs' : 'sm'}
          disabled={node.press === null}
          // Its own width, as on Claude Code's other surfaces, even in a stretching column.
          className={cn('w-fit max-w-full justify-start', node.card && 'h-auto text-left')}
          {...modHotkeyAttributes(node.hotkey, node.press?.plugin)}
          onClick={() => {
            if (node.press) {
              void act({ action: 'press', ...node.press })
            }
          }}
        >
          {node.card ? (
            <div className="flex min-w-0 items-center gap-1.5 py-1">
              <ModPaneChildren nodes={node.card} paneId={paneId} act={act} />
            </div>
          ) : (
            <span className="truncate">
              <ModPaneInlines inlines={node.label} />
            </span>
          )}
        </Button>
      )
    case 'markdown':
      return (
        <NativeChatMarkdown
          content={node.text}
          variant="document"
          renderImages={false}
          // Plugin text: http(s) links only, never a file the chat's own replies may open.
          urlTransform={modPaneMarkdownUrlTransform}
          renderCodeBlock={NativeChatCodeBlock}
          className={cn('min-w-0 text-sm', node.dim && 'text-chat-foreground-faint')}
        />
      )
    case 'input':
      return <ModPaneField node={node} paneId={paneId} act={act} />
    case 'select':
      return <ModPaneSelect node={node} paneId={paneId} act={act} />
    case 'progress':
      return (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-chat-foreground-faint">
            <span className="truncate">{node.label}</span>
            {node.fraction === null ? (
              <LoadingSpinner className="size-3" />
            ) : (
              <span className="tabular-nums">
                {node.valueText ?? `${Math.round(node.fraction * 100)}%`}
              </span>
            )}
          </div>
          {node.fraction === null ? null : (
            <Progress value={node.fraction * 100} aria-label={node.label} />
          )}
        </div>
      )
    case 'code':
      return (
        <pre className="scrollbar-sleek min-w-0 overflow-x-auto rounded-md border border-chat-code-border bg-chat-code-surface p-2 font-mono text-chat-code text-chat-code-foreground">
          {node.source}
        </pre>
      )
    case 'engine':
      return <ModSiteEngine />
    case 'svg':
      return <NativeChatModSvg node={node} />
    case 'image':
      return (
        <img
          src={node.src}
          alt={node.alt}
          draggable={false}
          className="w-auto max-w-full object-contain"
          style={{ maxWidth: `min(100%, ${node.columns}ch)`, maxHeight: `${node.rows}lh` }}
        />
      )
    case 'client':
      return <NativeChatModClient node={node} />
    case 'unsupported':
      return <ModPaneUnsupported element={node.element} />
  }
}

function ModPaneChildren({
  nodes,
  paneId,
  act
}: {
  nodes: ModPaneNode[]
  paneId: string
  act: ModPaneAct
}): React.JSX.Element {
  return (
    <>
      {nodes.map((child) => (
        // A keyed field keeps the person's typing across redraws.
        <ModPaneNodeView key={child.id} node={child} paneId={paneId} act={act} />
      ))}
    </>
  )
}

/** One pane's drawing, from the tree `readModPaneTree` checked. */
export function NativeChatModPaneTree({
  tree,
  paneId,
  act
}: {
  tree: ModPaneNode
  paneId: string
  act: ModPaneAct
}): React.JSX.Element {
  return <ModPaneNodeView key={tree.id} node={tree} paneId={paneId} act={act} />
}
