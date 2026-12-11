import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CircleMinus, CirclePlus, CornerDownRight, History, User } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import type {
  BotGroupThreadMissingParentNode,
  BotGroupThreadNode
} from '../../../../shared/bots/bot-group'
import { BotAvatarTile } from './BotAvatar'
import { BOT_MASCOT_URLS } from './bot-mascots'

/**
 * Disclosure container using `hidden="until-found"` + `beforematch` so collapsed branches remain
 * discoverable via browser / Orca Find-in-page and automatically expand on match.
 * Outer element intentionally carries zero borders, padding, or backgrounds.
 */
export function UntilFoundRegion({
  hidden,
  onBeforeMatch,
  innerClassName,
  children
}: {
  hidden: boolean
  onBeforeMatch: () => void
  innerClassName?: string
  children: ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const onBeforeMatchRef = useRef(onBeforeMatch)

  useEffect(() => {
    onBeforeMatchRef.current = onBeforeMatch
  }, [onBeforeMatch])

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    if (hidden) {
      element.setAttribute('hidden', 'until-found')
    } else {
      element.removeAttribute('hidden')
    }
  }, [hidden])

  useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    const handleBeforeMatch = (): void => {
      onBeforeMatchRef.current()
    }
    element.addEventListener('beforematch', handleBeforeMatch)
    return () => element.removeEventListener('beforematch', handleBeforeMatch)
  }, [])

  return (
    <div ref={ref} data-thread-until-found={hidden ? 'hidden' : 'visible'}>
      <div className={innerClassName}>{children}</div>
    </div>
  )
}

/** Vertical neutral Reddit threadline with an always-visible circular `⊖` button seated at the parent rail's bottom level. */
export function ThreadlineRailButton({
  active,
  label,
  onCollapse,
  onActiveChange
}: {
  active: boolean
  label: string
  onCollapse: () => void
  onActiveChange: (active: boolean) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-expanded="true"
      aria-label={label}
      data-threadline-button=""
      data-threadline-active={active ? 'true' : undefined}
      onClick={onCollapse}
      onMouseEnter={() => onActiveChange(true)}
      onMouseLeave={() => onActiveChange(false)}
      onFocus={() => onActiveChange(true)}
      onBlur={() => onActiveChange(false)}
      className="relative flex h-full min-h-6 w-6 cursor-pointer items-end justify-center rounded-sm pb-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute top-1 bottom-0 left-[11px] w-[1.5px] rounded-full transition-colors duration-150 motion-reduce:transition-none',
          active ? 'bg-foreground/60' : 'bg-border/80'
        )}
      />
      <span
        aria-hidden
        data-threadline-minus=""
        className={cn(
          'relative z-10 flex size-5 items-center justify-center rounded-full bg-chat-canvas transition-colors duration-150 motion-reduce:transition-none',
          active ? 'text-foreground' : 'text-muted-foreground'
        )}
      >
        <CircleMinus className="size-4" />
      </span>
    </button>
  )
}

/**
 * Wraps one direct child beneath an expanded parent, drawing the neutral curved elbow (`╰─`) and
 * stopping the parent vertical stem cleanly on the last child with zero dangling stub.
 */
export function ChildBranchSlot({
  indent,
  isLast,
  parentRailActive,
  cappedParentAuthor,
  cappedDepth,
  onCollapseParent,
  onParentRailActiveChange,
  children
}: {
  indent: boolean
  isLast: boolean
  parentRailActive: boolean
  cappedParentAuthor?: string
  cappedDepth?: number
  onCollapseParent: () => void
  onParentRailActiveChange: (active: boolean) => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()

  if (!indent) {
    return (
      <div className="relative pt-3" data-thread-depth-capped="true">
        <div className="mb-1.5 flex items-center gap-1.5 pl-1 text-2xs text-chat-foreground-faint">
          <CornerDownRight aria-hidden className="size-3 shrink-0 opacity-75" />
          <span>
            {cappedParentAuthor
              ? t('bots.groups.thread.continuingFrom', 'Continuing from {{author}}', {
                  author: cappedParentAuthor
                })
              : t('bots.groups.thread.continuedThread', 'Continued thread')}
          </span>
          {cappedDepth !== undefined ? (
            <span className="rounded bg-muted/70 px-1 py-0.25 font-mono text-3xs tabular-nums">
              L{cappedDepth}
            </span>
          ) : null}
        </div>
        {children}
      </div>
    )
  }

  return (
    <div
      className="relative pl-8 pt-3"
      data-thread-child-slot=""
      data-thread-last-child={isLast ? 'true' : undefined}
    >
      {!isLast ? (
        <div
          role="presentation"
          onClick={onCollapseParent}
          onMouseEnter={() => onParentRailActiveChange(true)}
          onMouseLeave={() => onParentRailActiveChange(false)}
          className="absolute top-0 bottom-0 left-0 w-6 cursor-pointer"
        >
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute top-0 bottom-0 left-[11px] w-[1.5px] transition-colors duration-150 motion-reduce:transition-none',
              parentRailActive ? 'bg-foreground/60' : 'bg-border/80'
            )}
          />
        </div>
      ) : (
        <div
          role="presentation"
          onClick={onCollapseParent}
          onMouseEnter={() => onParentRailActiveChange(true)}
          onMouseLeave={() => onParentRailActiveChange(false)}
          className="absolute top-0 left-0 h-6 w-6 cursor-pointer"
        />
      )}
      <span
        aria-hidden
        data-thread-elbow=""
        data-threadline-active={parentRailActive ? 'true' : undefined}
        className={cn(
          'pointer-events-none absolute top-0 left-[11px] h-[24px] w-[19px] rounded-bl-[10px] border-b-[1.5px] border-l-[1.5px] transition-colors duration-150 motion-reduce:transition-none',
          parentRailActive ? 'border-foreground/60' : 'border-border/80'
        )}
      />
      {children}
    </div>
  )
}

/** Compact single-line Reddit collapsed pill (`⊕ [Avatar] Author · "preview..." · N replies`). */
export function CollapsedBranchPill({
  authorName,
  isOwner,
  avatar,
  previewText,
  replyCount,
  onExpand
}: {
  authorName: string
  isOwner?: boolean
  avatar?: string | null
  previewText: string
  replyCount: number
  onExpand: () => void
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()

  const parsedAvatar = parseBotAvatar(avatar ?? null)
  const avatarSrc = parsedAvatar?.kind === 'mascot' ? BOT_MASCOT_URLS[parsedAvatar.id] : null
  const repliesLabel =
    replyCount === 1
      ? t('bots.groups.thread.oneReply', '1 reply')
      : t('bots.groups.thread.manyReplies', '{{value0}} replies', { value0: replyCount })
  const expandLabel = t('bots.groups.thread.expandBranch', 'Expand {{author}} thread', {
    author: authorName
  })

  return (
    <button
      type="button"
      aria-expanded="false"
      aria-label={expandLabel}
      data-thread-collapsed-pill=""
      onClick={onExpand}
      className="group/pill flex min-h-7 w-full min-w-0 items-center gap-2 rounded-lg border border-transparent bg-muted/45 px-2 py-1 text-left text-xs text-chat-foreground-faint transition-colors hover:border-border/80 hover:bg-muted/80 hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <CirclePlus
        aria-hidden
        data-threadline-plus=""
        className="size-4 shrink-0 text-muted-foreground transition-colors group-hover/pill:text-foreground"
      />
      {isOwner ? (
        <span
          aria-hidden
          className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border/80 bg-muted text-chat-foreground"
        >
          <User className="size-3" />
        </span>
      ) : (
        <BotAvatarTile
          src={avatarSrc}
          fallback={botFallback({ name: authorName, avatar: avatar ?? null })}
          className="size-5 shrink-0 rounded-md text-3xs"
        />
      )}
      <span className="shrink-0 font-medium text-chat-foreground">{authorName}</span>
      {previewText ? (
        <>
          <span aria-hidden className="shrink-0 opacity-60">
            ·
          </span>
          <span className="min-w-0 flex-1 truncate text-chat-foreground-faint">
            “{previewText}”
          </span>
        </>
      ) : (
        <span className="flex-1" />
      )}
      {replyCount > 0 ? (
        <>
          <span aria-hidden className="shrink-0 opacity-60">
            ·
          </span>
          <span className="shrink-0 rounded-full bg-background/70 px-1.5 py-0.5 text-2xs font-medium text-chat-foreground-faint tabular-nums">
            {repliesLabel}
          </span>
        </>
      ) : null}
    </button>
  )
}

/** Off-page synthetic parent placeholder grouping children whose root predates the loaded page. */
export function MissingParentNodeView({
  node,
  collapsed,
  hoveredRailId,
  maxVisualDepth,
  onToggleCollapse,
  onExpand,
  onLoadEarlier,
  renderNode
}: {
  node: BotGroupThreadMissingParentNode
  collapsed: boolean
  hoveredRailId?: string | null
  maxVisualDepth: number
  onToggleCollapse: (branchId: string) => void
  onExpand: (branchId: string) => void
  onLoadEarlier?: () => void
  renderNode: (node: BotGroupThreadNode, visualDepth: number, parentMessageId?: string) => ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const [hovered, setHovered] = useState(false)
  const branchId = node.id
  const railActive = hovered || hoveredRailId === branchId
  const label = t('bots.groups.thread.earlierParentMessage', 'Earlier message')
  const collapseLabel = t('bots.groups.thread.collapseBranch', 'Collapse {{author}} thread', {
    author: label
  })

  return (
    <div data-thread-node-id={node.id} data-thread-kind="missing-parent">
      {collapsed ? (
        <CollapsedBranchPill
          authorName={label}
          isOwner
          previewText={t('bots.groups.thread.earlierParentHint', 'Earlier parent message')}
          replyCount={node.descendantCount}
          onExpand={() => onExpand(branchId)}
        />
      ) : null}
      <UntilFoundRegion hidden={collapsed} onBeforeMatch={() => onExpand(branchId)}>
        <div className="flex min-h-6 items-center gap-2 text-xs text-chat-foreground-faint">
          <span
            aria-hidden
            className="flex size-6 shrink-0 items-center justify-center rounded-md border border-dashed border-border bg-muted/40 text-chat-foreground-faint"
          >
            <History className="size-3.5" />
          </span>
          <span className="font-medium text-chat-foreground-faint">{label}</span>
          {onLoadEarlier ? (
            <button
              type="button"
              onClick={onLoadEarlier}
              className="rounded px-1.5 py-0.5 text-xs text-chat-foreground underline-offset-2 transition-colors hover:bg-muted/70 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('bots.groups.thread.loadEarlierParent', 'Load earlier parent')}
            </button>
          ) : null}
        </div>
        {node.children.length > 0 ? (
          <>
            <div className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-2">
              <div className="relative">
                <ThreadlineRailButton
                  active={railActive}
                  label={collapseLabel}
                  onCollapse={() => onToggleCollapse(branchId)}
                  onActiveChange={setHovered}
                />
              </div>
              <div className="min-h-6" />
            </div>
            <div>
              {node.children.map((child, index) => (
                <ChildBranchSlot
                  key={child.id}
                  indent={node.visualDepth < maxVisualDepth}
                  isLast={index === node.children.length - 1}
                  parentRailActive={railActive}
                  cappedParentAuthor={label}
                  cappedDepth={child.depth}
                  onCollapseParent={() => onToggleCollapse(branchId)}
                  onParentRailActiveChange={setHovered}
                >
                  {renderNode(
                    child,
                    Math.min(node.visualDepth + 1, maxVisualDepth),
                    node.messageId
                  )}
                </ChildBranchSlot>
              ))}
            </div>
          </>
        ) : null}
      </UntilFoundRegion>
    </div>
  )
}
