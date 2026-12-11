import { useState, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  botGroupThreadNodePreview,
  type BotGroupMessage,
  type BotGroupRemoteAsk as RemoteAsk,
  type BotGroupThreadMessageNode,
  type BotGroupThreadNode,
  type BotGroupThreadTurnNode
} from '../../../../shared/bots/bot-group'
import { botGroupPeerLine } from '../../../../shared/bots/bot-group-peer-line'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'
import { BotGroupRemoteAsk } from './BotGroupRemoteAsk'
import type { BotGroupReplyTarget } from './BotGroupReplyBanner'
import { BotGroupTurn } from './BotGroupTurn'
import {
  ChildBranchSlot,
  CollapsedBranchPill,
  ThreadlineRailButton,
  UntilFoundRegion
} from './BotGroupThreadTreeParts'
import { useBranchDisclosureFocus } from './use-branch-disclosure-focus'
import {
  activeWorkersForBotGroupTurn,
  type BotGroupBranchLiveActivity,
  type BotGroupTurnSession
} from './bot-group-turn-live-status'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'

export type BotGroupFileContext =
  ReturnType<typeof useBotGroupFileContexts> extends Map<string, infer Context> ? Context : never

export type TreeRenderContext = {
  hostId: ExecutionHostId
  groupId: string
  threadId?: string
  tabId: string
  isVisible: boolean
  sessions: ReadonlyMap<string, BotGroupTurnSession>
  workersByDispatchId: ReadonlyMap<string, OrchestrationSessionWorker>
  liveActivityByNode: ReadonlyMap<string, BotGroupBranchLiveActivity>
  fileContexts: ReadonlyMap<string, BotGroupFileContext>
  roomContext: BotGroupFileContext | null
  roomLinks: BotGroupRoomLinks
  roomRows: BotGroupTranscriptRows
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  maxVisualDepth: number
  collapsedIds: ReadonlySet<string>
  onToggleCollapse: (branchId: string) => void
  expand: (branchId: string) => void
  renderNode: (node: BotGroupThreadNode, visualDepth: number, parentMessageId?: string) => ReactNode
  highlightedNodeId?: string | null
  hoveredRailId?: string | null
  onStop: (botId: string) => void
  onReplyToMessage: (target: BotGroupReplyTarget) => void
  onReplyToBot: (botId: string) => void
  onLoadEarlier?: () => void
  scrollMessageToTop: (element: HTMLElement) => void
}

export const HIGHLIGHT_RING_CLASS =
  'rounded-xl bg-primary/[0.07] ring-1 ring-primary/45 px-2 py-1.5 -mx-1.5 transition-colors duration-300 motion-reduce:transition-none'

function PeerMetaBadge({ message }: { message: BotGroupMessage }): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  if (!message.requester && !message.answeredBy && !message.fromItems && !message.pausedAfter) {
    return null
  }
  const line = botGroupPeerLine(message)
  const text =
    line.kind === 'asked'
      ? t('bots.groups.peerAsked', '{{from}} asked {{to}}', line)
      : line.kind === 'told'
        ? t('bots.groups.peerTold', '{{from}} told {{to}}', line)
        : line.kind === 'read'
          ? t('bots.groups.peerReplyRead', "{{reader}} read {{peer}}'s reply", line)
          : line.kind === 'items'
            ? t('bots.groups.peerReadItems', '{{bot}} read an update to its items', line)
            : line.kind === 'paused'
              ? t(
                  'bots.groups.handoffsPaused',
                  'Paused after {{count}} hand-offs. Reply to continue.',
                  line
                )
              : t('bots.groups.peerFollowedUp', '{{bot}} followed up', line)
  return (
    <p data-group-peer-request className="text-xs text-chat-foreground-faint">
      {text}
    </p>
  )
}

export function TurnNodeView({
  node,
  parentMessageId,
  visualDepth,
  ctx
}: {
  node: BotGroupThreadTurnNode
  parentMessageId?: string
  visualDepth: number
  ctx: TreeRenderContext
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const [hovered, setHovered] = useState(false)
  const { turn } = node
  const branchId = node.id
  const collapsed = ctx.collapsedIds.has(branchId)
  const disclosureFocus = useBranchDisclosureFocus(collapsed)
  const hasChildren = node.children.length > 0
  const railActive = hovered || ctx.hoveredRailId === branchId
  const isHighlighted =
    ctx.highlightedNodeId === branchId || ctx.highlightedNodeId === turn.operationId
  const preview = botGroupThreadNodePreview(node)
  const collapseLabel = t('bots.groups.thread.collapseBranch', 'Collapse {{author}} thread', {
    author: turn.botName
  })
  const handleCollapse = (): void => {
    disclosureFocus.focusOnCollapse()
    setHovered(false)
    ctx.onToggleCollapse(branchId)
  }
  const handleExpand = (): void => {
    disclosureFocus.focusOnExpand()
    ctx.expand(branchId)
  }

  return (
    <div
      data-thread-node-id={branchId}
      data-thread-turn-id={turn.operationId}
      data-thread-depth={node.depth}
      data-thread-visual-depth={visualDepth}
      data-thread-highlighted={isHighlighted ? 'true' : undefined}
      className={cn(isHighlighted && HIGHLIGHT_RING_CLASS)}
    >
      {collapsed ? (
        <CollapsedBranchPill
          authorName={turn.botName}
          avatar={turn.avatar}
          previewText={preview}
          replyCount={node.descendantCount}
          liveActivity={ctx.liveActivityByNode.get(branchId)}
          buttonRef={disclosureFocus.expandButtonRef}
          onExpand={handleExpand}
        />
      ) : null}
      <UntilFoundRegion hidden={collapsed} onBeforeMatch={() => ctx.expand(branchId)}>
        <BotGroupTurn
          hostId={ctx.hostId}
          groupId={ctx.groupId}
          threadId={ctx.threadId}
          turn={turn}
          tabId={ctx.tabId}
          isVisible={ctx.isVisible}
          files={ctx.fileContexts.get(turn.botId) ?? null}
          roomLinks={ctx.roomLinks}
          roomRows={ctx.roomRows}
          session={ctx.sessions.get(turn.sessionId)}
          activeWorkers={activeWorkersForBotGroupTurn(turn, ctx.workersByDispatchId)}
          onStop={ctx.onStop}
          onReply={(botId) => {
            if (parentMessageId) {
              ctx.onReplyToMessage({
                messageId: parentMessageId,
                operationId: turn.operationId,
                botId,
                authorName: turn.botName,
                previewText: preview
              })
            } else {
              ctx.onReplyToBot(botId)
            }
          }}
          scrollMessageToTop={ctx.scrollMessageToTop}
          threadRail={
            hasChildren ? (
              <ThreadlineRailButton
                active={railActive}
                label={collapseLabel}
                buttonRef={disclosureFocus.collapseButtonRef}
                onCollapse={handleCollapse}
                onActiveChange={setHovered}
              />
            ) : null
          }
        />
        {hasChildren ? (
          <div>
            {node.children.map((child, index) => (
              <ChildBranchSlot
                key={child.id}
                indent={visualDepth < ctx.maxVisualDepth}
                isLast={index === node.children.length - 1}
                parentRailActive={railActive}
                cappedParentAuthor={turn.botName}
                cappedDepth={child.depth}
                onCollapseParent={handleCollapse}
                onParentRailActiveChange={setHovered}
              >
                {ctx.renderNode(
                  child,
                  Math.min(visualDepth + 1, ctx.maxVisualDepth),
                  parentMessageId
                )}
              </ChildBranchSlot>
            ))}
          </div>
        ) : null}
      </UntilFoundRegion>
    </div>
  )
}

export function BotMessageNodeView({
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
  const handleCollapse = (): void => {
    disclosureFocus.focusOnCollapse()
    setHovered(false)
    ctx.onToggleCollapse(branchId)
  }
  const handleExpand = (): void => {
    disclosureFocus.focusOnExpand()
    ctx.expand(branchId)
  }
  const firstChild = node.children[0]
  const primaryTurnNode =
    firstChild?.kind === 'turn' &&
    firstChild.turn.operationId === node.message.turns[0]?.operationId
      ? firstChild
      : undefined
  const remainingChildren = primaryTurnNode ? node.children.slice(1) : node.children
  const primaryTurn = primaryTurnNode?.turn
  const isHighlighted =
    ctx.highlightedNodeId === node.id ||
    (primaryTurnNode !== undefined &&
      (ctx.highlightedNodeId === primaryTurnNode.id ||
        ctx.highlightedNodeId === primaryTurnNode.turn.operationId))
  const authorName =
    primaryTurn?.botName ?? (node.message.author.kind === 'bot' ? node.message.author.name : '')
  const previewText = botGroupThreadNodePreview(node)
  const collapseLabel = t('bots.groups.thread.collapseBranch', 'Collapse {{author}} thread', {
    author: authorName
  })

  const subItems: (
    | { kind: 'remote-ask'; key: string; ask: RemoteAsk }
    | { kind: 'child'; key: string; node: BotGroupThreadNode }
  )[] = [
    ...(primaryTurnNode?.children ?? []).map((child) => ({
      kind: 'child' as const,
      key: child.id,
      node: child
    })),
    ...remainingChildren.map((child) => ({
      kind: 'child' as const,
      key: child.id,
      node: child
    })),
    ...(node.message.remoteAsks ?? []).map((ask) => ({
      kind: 'remote-ask' as const,
      key: `ask:${ask.requestId}`,
      ask
    }))
  ]

  const hasSubItems = subItems.length > 0
  const replyCount = subItems.reduce(
    (sum, item) => sum + (item.kind === 'remote-ask' ? 1 : 1 + item.node.descendantCount),
    0
  )
  const childVisualDepth = Math.min(visualDepth + 1, ctx.maxVisualDepth)

  return (
    <article
      data-thread-node-id={node.id}
      data-thread-primary-turn-node-id={primaryTurnNode?.id}
      data-thread-turn-id={primaryTurn?.operationId}
      data-thread-depth={node.depth}
      data-thread-visual-depth={visualDepth}
      data-thread-highlighted={isHighlighted ? 'true' : undefined}
      className={cn(isHighlighted && HIGHLIGHT_RING_CLASS)}
    >
      {collapsed ? (
        <CollapsedBranchPill
          authorName={authorName}
          avatar={primaryTurn?.avatar}
          previewText={previewText}
          replyCount={replyCount}
          liveActivity={ctx.liveActivityByNode.get(branchId)}
          buttonRef={disclosureFocus.expandButtonRef}
          onExpand={handleExpand}
        />
      ) : null}
      <UntilFoundRegion hidden={collapsed} onBeforeMatch={() => ctx.expand(branchId)}>
        {primaryTurn ? (
          <BotGroupTurn
            hostId={ctx.hostId}
            groupId={ctx.groupId}
            threadId={ctx.threadId}
            turn={primaryTurn}
            allowQuietWake={Boolean(
              node.message.fromItems && node.message.turns.length === 1 && !hasSubItems
            )}
            tabId={ctx.tabId}
            isVisible={ctx.isVisible}
            files={ctx.fileContexts.get(primaryTurn.botId) ?? null}
            roomLinks={ctx.roomLinks}
            roomRows={ctx.roomRows}
            session={ctx.sessions.get(primaryTurn.sessionId)}
            activeWorkers={activeWorkersForBotGroupTurn(primaryTurn, ctx.workersByDispatchId)}
            onStop={ctx.onStop}
            onReply={(botId) =>
              ctx.onReplyToMessage({
                messageId: node.message.id,
                operationId: primaryTurn.operationId,
                botId,
                authorName: primaryTurn.botName,
                previewText
              })
            }
            scrollMessageToTop={ctx.scrollMessageToTop}
            beforeBody={<PeerMetaBadge message={node.message} />}
            threadRail={
              hasSubItems ? (
                <ThreadlineRailButton
                  active={railActive}
                  label={collapseLabel}
                  buttonRef={disclosureFocus.collapseButtonRef}
                  onCollapse={handleCollapse}
                  onActiveChange={setHovered}
                />
              ) : null
            }
          />
        ) : (
          <BotGroupPeerRequestLine message={node.message} />
        )}
        {hasSubItems ? (
          <div>
            {subItems.map((item, index) => (
              <ChildBranchSlot
                key={item.key}
                indent={visualDepth < ctx.maxVisualDepth}
                isLast={index === subItems.length - 1}
                parentRailActive={railActive}
                cappedParentAuthor={authorName}
                cappedDepth={item.kind === 'child' ? item.node.depth : node.depth + 1}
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
