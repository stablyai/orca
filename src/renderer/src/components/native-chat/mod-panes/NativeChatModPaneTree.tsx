import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { useNativeChatLinkClick } from '../links/actions/native-chat-link-click-context'
import type { ModPaneInline, ModPaneNode } from './mod-pane-tree-model'
import { modPaneMarkdownUrlTransform } from './mod-pane-tree'
import {
  BORDER_TONES,
  SURFACE_TONES,
  boxStyle,
  lineClamp,
  textClasses
} from './mod-pane-tree-style'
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
          <span key={inline.id} className={textClasses(inline.style)}>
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

function ModPaneNodeView({
  node,
  paneId,
  act
}: {
  node: ModPaneNode
  paneId: string
  act: ModPaneAct
}): React.JSX.Element {
  switch (node.kind) {
    case 'box': {
      const { layout } = node
      return (
        <div
          className={cn(
            'flex min-w-0',
            layout.border && 'rounded-md border',
            layout.border?.dashed && 'border-dashed',
            layout.border && BORDER_TONES[layout.border.tone ?? 'default'],
            layout.surface && SURFACE_TONES[layout.surface],
            layout.surface && layout.surface !== 'default' && 'rounded-md',
            layout.clips && 'overflow-hidden',
            layout.scrollsX && 'scrollbar-sleek overflow-x-auto',
            layout.mono && 'font-mono'
          )}
          style={boxStyle(layout)}
        >
          <ModPaneChildren nodes={node.children} paneId={paneId} act={act} />
        </div>
      )
    }
    case 'text':
      return (
        <div
          className={cn(
            'min-w-0 text-sm break-words whitespace-pre-wrap',
            node.style.tone === null && 'text-chat-foreground',
            textClasses(node.style)
          )}
          style={lineClamp(node.style)}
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
          size="sm"
          disabled={node.press === null}
          // Its own width, as on Claude Code's other surfaces, even in a stretching column.
          className="w-fit max-w-full justify-start"
          onClick={() => {
            if (node.press) {
              void act({ action: 'press', ...node.press })
            }
          }}
        >
          <span className="truncate">
            <ModPaneInlines inlines={node.label} />
          </span>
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
    case 'svg':
      return (
        <img
          src={node.src}
          alt={node.alt}
          draggable={false}
          className="max-w-full"
          style={{ width: node.width ?? undefined, height: node.height ?? undefined }}
        />
      )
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
