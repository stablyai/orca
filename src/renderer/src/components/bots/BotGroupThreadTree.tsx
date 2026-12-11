import { useMemo, useState, type ReactNode } from 'react'
import { Reply, User } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  botGroupThreadNodePreview,
  DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH,
  type BotGroupRemoteAsk as RemoteAsk,
  type BotGroupThreadMessageNode,
  type BotGroupThreadNode,
  type BotGroupThreadRoot
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { MessageRow } from '../native-chat/messages/rows/NativeChatMessageRow'
import { NativeChatUserMessageBody } from '../native-chat/messages/rows/NativeChatUserMessageBody'
import { NativeChatImageAttachments } from '../native-chat/media/images/NativeChatImageAttachments'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'
import type { BotGroupReplyTarget } from './BotGroupReplyBanner'
import {
  ChildBranchSlot,
  CollapsedBranchPill,
  ThreadlineRailButton,
  UntilFoundRegion
} from './BotGroupThreadTreeParts'
import { MissingParentNodeView } from './BotGroupMissingParentNode'
import {
  BotMessageNodeView,
  HIGHLIGHT_RING_CLASS,
  TurnNodeView,
  type BotGroupFileContext,
  type TreeRenderContext
} from './BotGroupThreadTreeNodes'
import { useBranchDisclosureFocus } from './use-branch-disclosure-focus'
import {
  collectBotGroupThreadLiveActivity,
  type BotGroupTurnSession
} from './bot-group-turn-live-status'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'

const EMPTY_WORKERS: ReadonlyMap<string, OrchestrationSessionWorker> = new Map()

export type BotGroupThreadTreeProps = {
  forest: readonly BotGroupThreadRoot[]
  hostId: ExecutionHostId
  groupId: string
  threadId?: string
  tabId: string
  isVisible: boolean
  sessions: ReadonlyMap<string, BotGroupTurnSession>
  workersByDispatchId?: ReadonlyMap<string, OrchestrationSessionWorker>
  fileContexts: ReadonlyMap<string, BotGroupFileContext>
  roomContext: BotGroupFileContext | null
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  maxVisualDepth?: number
  collapsedIds: ReadonlySet<string>
  onToggleCollapse: (branchId: string) => void
  onExpandBranch?: (branchId: string) => void
  highlightedNodeId?: string | null
  /** Optional controlled rail id for deterministic hover states in fixtures. */
  hoveredRailId?: string | null
  onStop: (botId: string) => void
  onReplyToMessage: (target: BotGroupReplyTarget) => void
  onReplyToBot: (botId: string) => void
  onLoadEarlier?: () => void
  scrollMessageToTop: (element: HTMLElement) => void
}

function formatMessageTime(timestamp: number): string | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return null
  }
  const date = new Date(timestamp)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

type OwnerSubBranch =
  | { kind: 'node'; key: string; node: BotGroupThreadNode }
  | { kind: 'remote-ask'; key: string; ask: RemoteAsk }

function OwnerMessageNodeView({
  node,
  visualDepth,
  ctx
}: {
  node: BotGroupThreadMessageNode
  visualDepth: number
  ctx: TreeRenderContext
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const [hovered, setHovered] = useState(false)
  const branchId = node.id
  const collapsed = ctx.collapsedIds.has(branchId)
  const disclosureFocus = useBranchDisclosureFocus(collapsed)
  const railActive = hovered || ctx.hoveredRailId === branchId
  const isHighlighted = ctx.highlightedNodeId === node.id
  const youLabel = t('bots.groups.you', 'You')
  const previewText = botGroupThreadNodePreview(node)
  const collapseLabel = t('bots.groups.thread.collapseBranch', 'Collapse {{author}} thread', {
    author: youLabel
  })
  const replyLabel = t('bots.groups.thread.replyToMessage', 'Reply to message')
  const handleCollapse = (): void => {
    disclosureFocus.focusOnCollapse()
    setHovered(false)
    ctx.onToggleCollapse(branchId)
  }
  const handleExpand = (): void => {
    disclosureFocus.focusOnExpand()
    ctx.expand(branchId)
  }

  const subBranches: OwnerSubBranch[] = [
    ...node.children.map((child) => ({ kind: 'node' as const, key: child.id, node: child })),
    ...(node.message.remoteAsks ?? []).map((ask) => ({
      kind: 'remote-ask' as const,
      key: `ask:${ask.requestId}`,
      ask
    }))
  ]

  const hasSubBranches = subBranches.length > 0
  const replyCount = node.descendantCount + (node.message.remoteAsks?.length ?? 0)
  const ownerRow = ctx.ownerRows.get(node.message.id)
  const timestamp = formatMessageTime(node.message.createdAt)
  const childVisualDepth = Math.min(visualDepth + 1, ctx.maxVisualDepth)

  return (
    <article
      data-thread-node-id={node.id}
      data-thread-depth={node.depth}
      data-thread-visual-depth={visualDepth}
      data-thread-highlighted={isHighlighted ? 'true' : undefined}
      className={cn(isHighlighted && HIGHLIGHT_RING_CLASS)}
    >
      {collapsed ? (
        <CollapsedBranchPill
          authorName={youLabel}
          isOwner
          previewText={previewText}
          replyCount={replyCount}
          liveActivity={ctx.liveActivityByNode.get(branchId)}
          buttonRef={disclosureFocus.expandButtonRef}
          onExpand={handleExpand}
        />
      ) : null}
      <UntilFoundRegion hidden={collapsed} onBeforeMatch={() => ctx.expand(branchId)}>
        <div className="group/node">
          <div className="flex min-h-6 items-center gap-2">
            <span
              aria-hidden
              className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-muted text-chat-foreground"
            >
              <User className="size-3.5" />
            </span>
            <span className="text-sm font-medium text-chat-foreground-strong">{youLabel}</span>
            {timestamp ? (
              <span className="text-xs text-chat-foreground-faint tabular-nums">{timestamp}</span>
            ) : null}
            <div className="ml-auto flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/node:opacity-100 group-focus-within/node:opacity-100 motion-reduce:transition-none">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={replyLabel}
                onClick={() =>
                  ctx.onReplyToMessage({
                    messageId: node.message.id,
                    authorName: youLabel,
                    previewText
                  })
                }
              >
                <Reply className="size-3.5" />
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-2">
            <div className="relative">
              {hasSubBranches ? (
                <ThreadlineRailButton
                  active={railActive}
                  label={collapseLabel}
                  buttonRef={disclosureFocus.collapseButtonRef}
                  onCollapse={handleCollapse}
                  onActiveChange={setHovered}
                />
              ) : null}
            </div>
            <div className="min-w-0 pt-1.5 pb-0.5">
              {node.message.automationRun && ownerRow ? (
                <MessageRow
                  message={ownerRow}
                  expandSignal={false}
                  structuredAttachments
                  runtimeContext={ctx.roomContext?.runtimeContext ?? null}
                  onScrollMessageToTop={ctx.scrollMessageToTop}
                />
              ) : (
                <div className="min-w-0 rounded-xl border border-chat-user-border bg-chat-user-surface px-3.5 py-2.5 text-sm text-chat-foreground-strong select-text">
                  {node.message.images?.length ? (
                    <NativeChatImageAttachments
                      blocks={node.message.images.map(({ path, name }) => ({
                        type: 'image-ref' as const,
                        path,
                        alt: name
                      }))}
                      runtimeContext={ctx.roomContext?.runtimeContext ?? null}
                      enablePreview={ctx.roomContext !== null}
                    />
                  ) : null}
                  {node.message.text ? (
                    <NativeChatUserMessageBody
                      messageId={node.message.id}
                      markdown={node.message.text}
                      structuredAttachments
                      runtimeContext={ctx.roomContext?.runtimeContext ?? null}
                    />
                  ) : null}
                </div>
              )}
            </div>
          </div>
        </div>
        {hasSubBranches ? (
          <div>
            {subBranches.map((item, index) => (
              <ChildBranchSlot
                key={item.key}
                indent={visualDepth < ctx.maxVisualDepth}
                isLast={index === subBranches.length - 1}
                parentRailActive={railActive}
                cappedParentAuthor={youLabel}
                cappedDepth={item.kind === 'node' ? item.node.depth : node.depth + 1}
                onCollapseParent={handleCollapse}
                onParentRailActiveChange={setHovered}
              >
                {item.kind === 'remote-ask' ? (
                  <BotGroupRemoteAsk ask={item.ask} />
                ) : (
                  ctx.renderNode(item.node, childVisualDepth, node.message.id)
                )}
              </ChildBranchSlot>
            ))}
          </div>
        ) : null}
      </UntilFoundRegion>
    </article>
  )
}

/**
 * Modern Reddit (`sh.reddit`) threaded conversation renderer for desktop Orca Bot Group rooms.
 * Uses static in-place root trees, neutral vertical threadlines with curved elbows (`╰─`),
 * always-visible circular `⊖`/`⊕` controls, `hidden="until-found"` disclosure, and depth capping.
 */
export function BotGroupThreadTree(props: BotGroupThreadTreeProps): React.JSX.Element {
  const {
    forest,
    maxVisualDepth = DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH,
    onExpandBranch,
    workersByDispatchId = EMPTY_WORKERS,
    ...rest
  } = props

  const liveActivityByNode = useMemo(
    () => collectBotGroupThreadLiveActivity(forest, rest.sessions, workersByDispatchId),
    [forest, rest.sessions, workersByDispatchId]
  )

  const renderNode = (
    node: BotGroupThreadNode,
    visualDepth: number,
    parentMessageId?: string
  ): ReactNode => {
    if (node.kind === 'missing-parent') {
      return (
        <MissingParentNodeView
          node={node}
          collapsed={ctx.collapsedIds.has(node.id)}
          liveActivity={liveActivityByNode.get(node.id)}
          hoveredRailId={ctx.hoveredRailId}
          maxVisualDepth={ctx.maxVisualDepth}
          onToggleCollapse={ctx.onToggleCollapse}
          onExpand={ctx.expand}
          onLoadEarlier={ctx.onLoadEarlier}
          renderNode={renderNode}
        />
      )
    }
    if (node.kind === 'turn') {
      return (
        <TurnNodeView
          node={node}
          parentMessageId={parentMessageId}
          visualDepth={visualDepth}
          ctx={ctx}
        />
      )
    }
    if (node.message.author.kind === 'owner') {
      return <OwnerMessageNodeView node={node} visualDepth={visualDepth} ctx={ctx} />
    }
    return <BotMessageNodeView node={node} visualDepth={visualDepth} ctx={ctx} />
  }

  const ctx: TreeRenderContext = {
    ...rest,
    workersByDispatchId,
    liveActivityByNode,
    maxVisualDepth,
    expand: (branchId) => {
      if (onExpandBranch) {
        onExpandBranch(branchId)
      } else if (props.collapsedIds.has(branchId)) {
        props.onToggleCollapse(branchId)
      }
    },
    renderNode
  }

  return (
    <div data-bot-group-thread-tree="" className="space-y-6">
      {forest.map((root) => (
        <div
          key={root.id}
          data-thread-root={root.id}
          className="border-t border-border/45 pt-5 first:border-t-0 first:pt-0"
        >
          {renderNode(root, 0)}
        </div>
      ))}
    </div>
  )
}
