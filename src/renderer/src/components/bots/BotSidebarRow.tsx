import React, { useRef, useState } from 'react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { HoverCardContent } from '@/components/ui/hover-card'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { WORKTREE_CARD_SURFACE_CLASS_NAME } from '@/components/sidebar/workspace-card/surface/worktree-card-surface'
import { WorktreeCardNotificationsMutedBadge } from '@/components/sidebar/workspace-card/identity/WorktreeCardNotificationsMutedBadge'
import { WorktreeTitleInlineRename } from '@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { cn } from '@/lib/class-names'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping
} from './bot-avatar-status-badge'
import { BotSidebarRowMenuContent } from './BotRowContextMenu'
import type { UsageLimitStopBadgeTip } from './BotUsageLimitMark'

/** One row of the Bots section, a bot's or a group's: picture, name and time, then its newest line. */
export type BotSidebarRowProps = {
  /** The row's picture: a bot's avatar, or a group's member faces. */
  avatar: React.ReactNode
  name: string
  /** A mark right after the name, such as a shared agent's people icon. */
  nameMark?: React.ReactNode
  /** Its home's key: the status and unread mark are the home's. */
  workspaceId: string
  hostId: ExecutionHostId
  /** The avatar shows exceptions and the row's end shows working; healthy states stay unmarked. */
  status: WorktreeStatus | null
  /** Its chat, worker or run stopped on a usage limit while the row is quiet: the corner's tooltip. */
  stopTip?: UsageLimitStopBadgeTip | null
  isUnread: boolean
  isActive: boolean
  dimmed?: boolean
  /** Its host is disconnected: Rename and Mark Read/Unread are off, as the caller's items are. */
  actionsDisabled?: boolean
  /** The Bots section's reorder: this row is where a drag starts. */
  dragHandle?: boolean
  /** Set for a row that folds: whether it is unfolded. */
  expanded?: boolean
  onOpen: (event: { detail: number; target: EventTarget; repeat?: boolean }) => void
  onRename: (name: string) => Promise<void>
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  /** How long ago its newest line happened. */
  age: string | null
  /** The second line, under the name. */
  line: React.ReactNode
  /** A column after both lines at the row's right edge, such as the fold toggle's strip. Given one,
   *  it shows the row's working state; otherwise the row's end shows it. */
  trailing?: React.ReactNode
  /** What the hover card shows, rendered only while it is open. */
  hoverDetails: (keyboardFocus: boolean) => React.ReactNode
  /** Rename and Mark Read/Unread lead the menu; these follow. */
  menuItems: React.ReactNode
  menuFooter: React.ReactNode
}

/** Every Bots row's frame, so a row of any kind lines up with the rest. A two-line workspace card's
 *  padding, so bots sit as tight as Projects' rows. */
export const BOT_SIDEBAR_ROW_CLASS_NAME = cn(
  WORKTREE_CARD_SURFACE_CLASS_NAME,
  'flex items-center pt-1.25 pb-1.25 pl-1.25'
)

/** A Bots row's picture, with a mark on its corner that takes no room of its own. */
export function BotSidebarRowPicture({
  picture,
  pictureClassName,
  pictureStyle,
  mark
}: {
  picture: React.ReactNode
  pictureClassName?: string
  pictureStyle?: React.CSSProperties
  mark: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="relative mr-2 shrink-0">
      <span className={cn('flex', pictureClassName)} style={pictureStyle}>
        {picture}
      </span>
      {mark}
    </span>
  )
}

export function BotSidebarRow({
  avatar,
  name,
  nameMark = null,
  workspaceId,
  hostId,
  status,
  stopTip = null,
  isUnread,
  isActive,
  expanded,
  dimmed = false,
  actionsDisabled = false,
  dragHandle = false,
  onOpen,
  onRename,
  beginRename = false,
  onBeginRenameConsumed,
  age,
  line,
  trailing = null,
  hoverDetails,
  menuItems,
  menuFooter
}: BotSidebarRowProps): React.JSX.Element {
  const [renameRequested, setRenameRequested] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [hoverOpen, setHoverOpen] = useState(false)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const hoverContent = useRef<HTMLDivElement>(null)
  const hoverTrigger = useRef<HTMLDivElement>(null)
  // Working shows once, at the row's end, where every working row shows it.
  const badgeStatus = status === 'working' ? null : status
  const badge = {
    status: badgeStatus,
    sleeping: useBotAvatarBadgeSleeping(workspaceId, badgeStatus),
    stopTip
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-worktree-card-surface="true"
          data-worktree-card-active={isActive ? 'primary' : undefined}
          aria-expanded={expanded}
          data-project-group-header-drag-handle={dragHandle ? '' : undefined}
          className={cn(
            BOT_SIDEBAR_ROW_CLASS_NAME,
            // A size container: the fold strip slims down in a narrow sidebar.
            'group/bot-row @container/bot-row',
            !isActive && 'worktree-sidebar-card-hover',
            dimmed && 'opacity-60'
          )}
          onClick={onOpen}
          onContextMenu={() => setHoverOpen(false)}
          // The title is the row's focus stop; its rename input keeps its own keys.
          onKeyDown={(event) => {
            // The unread bell is a button of its own.
            if (event.target instanceof Element && event.target.closest('button')) {
              return
            }
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onOpen(event)
            }
          }}
        >
          {/* Exceptions sit on the picture's corner, the same in both card styles. */}
          <BotSidebarRowPicture
            picture={avatar}
            pictureStyle={botAvatarBadgeCutout(badge)}
            mark={<BotAvatarStatusBadge {...badge} />}
          />
          {/* Opens on pointer rest like Activity's cards, so sweeping across rows doesn't flash them.
              The trigger runs to the row's end, fold toggle included, so the card always opens past
              the sidebar's edge as a workspace row's does. */}
          <ActivityThreadHoverCardRoot
            open={hoverOpen && !renaming}
            enabled={!renaming}
            onOpenChange={setHoverOpen}
            closeDelay={120}
            trigger={
              <div
                ref={hoverTrigger}
                className={cn(
                  'flex min-w-0 flex-1 gap-1 self-stretch',
                  actionsDisabled &&
                    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
                )}
                // The name takes focus only while it can be renamed; otherwise the row still can.
                tabIndex={actionsDisabled ? 0 : undefined}
                onFocus={(event) => setKeyboardFocus(event.target.matches(':focus-visible'))}
                onKeyDown={(event) => {
                  if (hoverOpen && event.key === 'Tab' && !event.shiftKey) {
                    const action = hoverContent.current?.querySelector<HTMLButtonElement>('button')
                    if (action) {
                      event.preventDefault()
                      event.stopPropagation()
                      action.focus()
                    }
                  }
                }}
                onBlur={(event) => {
                  setKeyboardFocus(false)
                  if (
                    event.relatedTarget instanceof Node &&
                    hoverContent.current?.contains(event.relatedTarget)
                  ) {
                    event.preventDefault()
                  }
                }}
              >
                <div className="flex min-w-0 flex-1 flex-col justify-center">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <WorktreeTitleInlineRename
                      displayName={name}
                      showUnreadEmphasis={isUnread}
                      dimReadTitle
                      className="text-[13px] leading-5"
                      editingClassName="flex-1"
                      onEditingChange={(editing) => {
                        setRenaming(editing)
                        if (editing) {
                          setHoverOpen(false)
                        }
                      }}
                      onRename={onRename}
                      disabled={actionsDisabled}
                      // The hover card already shows the full name.
                      titleWrapper={(title) => title}
                      beginEditing={renameRequested || beginRename}
                      onBeginEditingConsumed={() => {
                        setRenameRequested(false)
                        onBeginRenameConsumed?.()
                      }}
                    />
                    {nameMark}
                    <WorktreeCardNotificationsMutedBadge worktreeId={workspaceId} />
                    {age ? (
                      <span className="ml-auto shrink-0 text-3xs leading-none text-muted-foreground tabular-nums">
                        {age}
                      </span>
                    ) : null}
                  </div>
                  {line}
                </div>
                {trailing ?? (status === 'working' ? <BotRowWorkingMark /> : null)}
              </div>
            }
          >
            <HoverCardContent
              ref={hoverContent}
              onKeyDown={(event) => {
                if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey)) {
                  event.preventDefault()
                  event.stopPropagation()
                  // A row that can't be renamed takes focus itself, not its name.
                  const back = actionsDisabled
                    ? hoverTrigger.current
                    : hoverTrigger.current?.querySelector<HTMLElement>(
                        '[data-worktree-title-inline-rename]'
                      )
                  back?.focus()
                  if (event.key === 'Escape') {
                    setHoverOpen(false)
                  }
                }
              }}
              onBlur={(event) => {
                if (
                  !(event.relatedTarget instanceof Node) ||
                  !event.currentTarget.contains(event.relatedTarget)
                ) {
                  setHoverOpen(false)
                }
              }}
              side="right"
              align="start"
              sideOffset={8}
              variant="workspace-details"
              // Portal clicks still bubble to the row through React.
              onClick={(event) => event.stopPropagation()}
            >
              {hoverOpen ? hoverDetails(keyboardFocus) : null}
            </HoverCardContent>
          </ActivityThreadHoverCardRoot>
        </div>
      </ContextMenuTrigger>
      <BotSidebarRowMenuContent
        workspaceId={workspaceId}
        hostId={hostId}
        isUnread={isUnread}
        actionsDisabled={actionsDisabled}
        onRename={() => setRenameRequested(true)}
        menuItems={menuItems}
        menuFooter={menuFooter}
      />
    </ContextMenu>
  )
}

function BotRowWorkingMark(): React.JSX.Element {
  const label = getWorktreeStatusLabel('working')
  return (
    // A chevron-wide slot follows it, so it lines up with the marks on fold rows' strips; a narrow
    // row's slimmer strip ends 2px nearer the edge, so the mark does too.
    <span
      role="img"
      aria-label={label}
      className="flex shrink-0 items-center gap-0.5 can-hover:pointer-fine:@max-[15rem]/bot-row:-mr-0.5"
    >
      <StatusIndicator status="working" showTooltip={false} aria-hidden />
      <span className="size-4" />
    </span>
  )
}
