import { useState, type ReactNode } from 'react'
import { History } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type {
  BotGroupThreadMissingParentNode,
  BotGroupThreadNode
} from '../../../../shared/bots/bot-group'
import {
  ChildBranchSlot,
  CollapsedBranchPill,
  ThreadlineRailButton,
  UntilFoundRegion
} from './BotGroupThreadTreeParts'
import { useBranchDisclosureFocus } from './use-branch-disclosure-focus'
import type { BotGroupBranchLiveActivity } from './bot-group-turn-live-status'

/** Off-page synthetic parent placeholder grouping children whose root predates the loaded page. */
export function MissingParentNodeView({
  node,
  collapsed,
  liveActivity,
  hoveredRailId,
  maxVisualDepth,
  onToggleCollapse,
  onExpand,
  onLoadEarlier,
  renderNode
}: {
  node: BotGroupThreadMissingParentNode
  collapsed: boolean
  liveActivity?: BotGroupBranchLiveActivity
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
  const disclosureFocus = useBranchDisclosureFocus(collapsed)
  const branchId = node.id
  const railActive = hovered || hoveredRailId === branchId
  const label = t('bots.groups.thread.earlierParentMessage', 'Earlier message')
  const collapseLabel = t('bots.groups.thread.collapseBranch', 'Collapse {{author}} thread', {
    author: label
  })
  const handleCollapse = (): void => {
    disclosureFocus.focusOnCollapse()
    setHovered(false)
    onToggleCollapse(branchId)
  }
  const handleExpand = (): void => {
    disclosureFocus.focusOnExpand()
    onExpand(branchId)
  }

  return (
    <div data-thread-node-id={node.id} data-thread-kind="missing-parent">
      {collapsed ? (
        <CollapsedBranchPill
          authorName={label}
          isOwner
          previewText={t('bots.groups.thread.earlierParentHint', 'Earlier parent message')}
          replyCount={node.descendantCount}
          liveActivity={liveActivity}
          buttonRef={disclosureFocus.expandButtonRef}
          onExpand={handleExpand}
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
                  buttonRef={disclosureFocus.collapseButtonRef}
                  onCollapse={handleCollapse}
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
                  onCollapseParent={handleCollapse}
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
