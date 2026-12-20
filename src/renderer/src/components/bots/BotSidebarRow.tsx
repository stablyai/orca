import React, { useState } from 'react'
import { Pin } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { HoverCardContent } from '@/components/ui/hover-card'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { WORKTREE_CARD_SURFACE_CLASS_NAME } from '@/components/sidebar/workspace-card/surface/worktree-card-frame-geometry'
import { WINDOW_MARKER_ROW_SURFACE_CLASS_NAME } from '@/components/window-ownership/WindowMarkerBadge'
import { WorktreeCardNotificationsMutedBadge } from '@/components/sidebar/workspace-card/identity/WorktreeCardNotificationsMutedBadge'
import { WorktreeTitleInlineRename } from '@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectDrawsWorktreeCardV2 } from '@/store/appearance/worktree-card-style'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping
} from './bot-avatar-status-badge'
import { BotBatchContextMenuContent } from './BotBatchContextMenu'
import { BotSidebarRowMenuContent } from './BotRowContextMenu'
import type { BotSidebarRowPin } from './use-bot-row-pin'
import type { BotSidebarRowSelection, BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import type { UsageLimitStopBadgeTip } from './BotUsageLimitMark'

export type { BotSidebarRowSelection }

/** One row of the Bots section, a bot's or a group's: picture, name and time, then its newest line. */
export type BotSidebarRowProps = {
  entryKey: string
  /** The row's picture: a bot's avatar, or a group's member faces. */
  avatar: React.ReactNode
  name: string
  /** A mark right after the name, such as a shared agent's people icon. */
  nameMark?: React.ReactNode
  /** A window ownership icon rendered in the timestamp slot on popped-out bot marker rows. */
  windowBadge?: React.ReactNode
  /** Set when this row is a marker for a bot owned by another window. */
  windowMarkerKey?: string | null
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
  /** Pin or Unpin after Rename, and the pin mark by the name while pinned. */
  pin?: BotSidebarRowPin
  /** Optional top-of-menu items (e.g. window actions) rendered before Rename. */
  menuHeader?: React.ReactNode
  /** Rename, Pin and Mark Read/Unread lead the menu; these follow. */
  menuItems: React.ReactNode
  menuFooter: React.ReactNode
  /** Multi-selection state and handlers from the Bots sidebar list. */
  selection?: BotSidebarRowSelection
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
  mark,
  windowMarker = false
}: {
  picture: React.ReactNode
  pictureClassName?: string
  pictureStyle?: React.CSSProperties
  mark: React.ReactNode
  windowMarker?: boolean
}): React.JSX.Element {
  return (
    <span
      data-window-marker-avatar={windowMarker ? '' : undefined}
      className="relative mr-2 shrink-0"
    >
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
  windowBadge = null,
  entryKey,
  windowMarkerKey = null,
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
  pin,
  menuHeader = null,
  menuItems,
  menuFooter,
  selection
}: BotSidebarRowProps): React.JSX.Element {
  const [renameRequested, setRenameRequested] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [hoverOpen, setHoverOpen] = useState(false)
  const v2ActivePaint = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    selectDrawsWorktreeCardV2
  )
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const [batchMenuEntries, setBatchMenuEntries] = useState<
    readonly BotSidebarSelectionEntry[] | null
  >(null)
  const isMultiSelected = selection?.isMultiSelected === true
  const isWindowMarker = Boolean(windowMarkerKey)
  // Working shows once, at the row's end, where every working row shows it.
  const badgeStatus = status === 'working' ? null : status
  const badge = {
    status: badgeStatus,
    sleeping: useBotAvatarBadgeSleeping(workspaceId, badgeStatus, hostId, windowMarkerKey),
    stopTip
  }
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) {
          setBatchMenuEntries(null)
        }
      }}
    >
      <ContextMenuTrigger asChild>
        <div
          data-worktree-card-surface="true"
          data-worktree-card-active={isActive ? 'primary' : undefined}
          data-worktree-card-v2-active-paint={v2ActivePaint ? '' : undefined}
          data-worktree-card-selected={(isMultiSelected && !isActive) || undefined}
          data-bot-window-marker={windowMarkerKey ?? undefined}
          aria-selected={isMultiSelected || undefined}
          aria-expanded={expanded}
          data-project-group-header-drag-handle={dragHandle && !renaming ? '' : undefined}
          className={cn(
            BOT_SIDEBAR_ROW_CLASS_NAME,
            // A size container: the fold strip slims down in a narrow sidebar.
            'group/bot-row @container/bot-row',
            isWindowMarker
              ? WINDOW_MARKER_ROW_SURFACE_CLASS_NAME
              : !isActive && 'worktree-sidebar-card-hover',
            isActive &&
              isMultiSelected &&
              selection?.isBatchSelection &&
              'ring-1 ring-worktree-sidebar-ring/35',
            dimmed && !isWindowMarker && 'opacity-60'
          )}
          onClick={(event) => {
            if (!renaming && event.detail <= 1 && selection?.onSelectionGesture(event)) {
              return
            }
            onOpen(event)
          }}
          onContextMenuCapture={() => {
            if (!selection) {
              return
            }
            const next = selection.onContextMenuSelect()
            setBatchMenuEntries(next.length > 1 ? next : null)
          }}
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
            windowMarker={isWindowMarker}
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
                className={cn(
                  'flex min-w-0 flex-1 gap-1 self-stretch',
                  actionsDisabled &&
                    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
                )}
                // The name takes focus only while it can be renamed; otherwise the row still can.
                tabIndex={actionsDisabled ? 0 : undefined}
                onFocus={(event) => setKeyboardFocus(event.target.matches(':focus-visible'))}
                onBlur={() => setKeyboardFocus(false)}
              >
                <div className="flex min-w-0 flex-1 flex-col justify-center">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <WorktreeTitleInlineRename
                      displayName={name}
                      showUnreadEmphasis={!isWindowMarker && isUnread}
                      dimReadTitle={!isWindowMarker}
                      className="text-[13px] leading-5"
                      editingClassName="flex-1"
                      editingPresentation="field"
                      inputClassName="h-5 focus-visible:ring-inset"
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
                    {renaming ? null : (
                      <>
                        {nameMark}
                        {pin?.pinned ? <BotRowPinnedMark /> : null}
                        <WorktreeCardNotificationsMutedBadge worktreeId={workspaceId} />
                        {windowBadge ? (
                          <span className="ml-auto flex shrink-0 items-center">{windowBadge}</span>
                        ) : age ? (
                          <span className="ml-auto shrink-0 text-3xs leading-none text-muted-foreground tabular-nums">
                            {age}
                          </span>
                        ) : null}
                      </>
                    )}
                  </div>
                  {line}
                </div>
                {renaming
                  ? null
                  : (trailing ??
                    (!isWindowMarker && status === 'working' ? <BotRowWorkingMark /> : null))}
              </div>
            }
          >
            <HoverCardContent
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
      {batchMenuEntries && batchMenuEntries.length > 1 ? (
        <BotBatchContextMenuContent
          entries={batchMenuEntries}
          onClearSelection={selection?.onClearSelection}
        />
      ) : (
        <BotSidebarRowMenuContent
          entryKey={entryKey}
          workspaceId={workspaceId}
          hostId={hostId}
          isUnread={isUnread}
          actionsDisabled={actionsDisabled}
          onRename={() => setRenameRequested(true)}
          pin={pin}
          menuHeader={menuHeader}
          menuClassName={windowMarkerKey ? 'w-56' : 'w-52'}
          menuItems={menuItems}
          menuFooter={menuFooter}
        />
      )}
    </ContextMenu>
  )
}

/** By the name, as the muted bell is. */
function BotRowPinnedMark(): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.row.pinned', 'Pinned')
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground/70"
    >
      <Pin className="size-3" aria-hidden="true" />
    </span>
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
