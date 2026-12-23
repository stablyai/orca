import React, { useState } from 'react'
import { Pin } from 'lucide-react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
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
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping
} from './bot-avatar-status-badge'
import { BotBatchContextMenuContent } from './BotBatchContextMenu'
import { BotSidebarRowMenuContent } from './BotRowContextMenu'
import {
  BOT_ROW_END_CLASS_NAME,
  BotRowMarkGlyph,
  BotRowText,
  type BotRowFold,
  type BotRowMark
} from './BotRowText'
import type { BotSidebarRowSelection, BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import type { UsageLimitStopBadgeTip } from './BotUsageLimitMark'

export type { BotSidebarRowSelection }

export type PinnedBotColumn = 1 | 2

/** One row of the Bots section, a bot's or a group's: picture, name and time, then its newest line. */
export type BotSidebarRowProps = {
  entryKey: string
  /** The row's picture: a bot's avatar, or a group's member faces. */
  avatar: React.ReactNode
  name: string
  /** A mark right before the time, such as a shared agent's people icon. */
  nameMark?: React.ReactNode
  /** A window ownership icon rendered in the timestamp slot on popped-out bot marker rows. */
  windowBadge?: React.ReactNode
  /** Set when this row is a marker for a bot owned by another window. */
  windowMarkerKey?: string | null
  /** What the row's end shows beside the window icon: its own work, or its folded workspaces' state. */
  windowMarkerStatus?: BotRowMark | null
  /** Its home's key: the status and unread mark are the home's. */
  workspaceId: string
  hostId: ExecutionHostId
  /** The avatar shows exceptions and the time spot shows working; healthy states stay unmarked. */
  status: WorktreeStatus | null
  /** Its chat, worker or run stopped on a usage limit while the row is quiet: the corner's tooltip. */
  stopTip?: UsageLimitStopBadgeTip | null
  isUnread: boolean
  isPinned?: boolean
  pinnedColumn?: PinnedBotColumn
  isActive: boolean
  dimmed?: boolean
  /** 호스트 연결이 끊기면 이름 변경, 고정, 읽음 상태 변경을 비활성화한다. */
  actionsDisabled?: boolean
  /** The Bots section's reorder: this row is where a drag starts. */
  dragHandle?: boolean
  onOpen: (event: { detail: number; target: EventTarget; repeat?: boolean }) => void
  onRename: (name: string) => Promise<void>
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  /** How long ago its newest line happened. */
  age: React.ReactNode
  /** The second line, under the name. */
  line: React.ReactNode
  /** At the end of the second line, such as new suggestions. */
  lineEnd?: React.ReactNode
  /** What stands in the time's place; left out, the row's own working state does. */
  mark?: BotRowMark | null
  /** Set for a row that folds. */
  fold?: BotRowFold | null
  /** What the hover card shows, rendered only while it is open. */
  hoverDetails: (keyboardFocus: boolean) => React.ReactNode
  /** Optional top-of-menu items (e.g. window actions) rendered before Rename. */
  menuHeader?: React.ReactNode
  /** Rename, Pin, and Mark Read/Unread surround these items. */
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
    <span className="relative mr-2 shrink-0">
      {/* Only the picture greys out in another window's row; its mark keeps its colour. */}
      <span
        data-window-marker-avatar={windowMarker ? '' : undefined}
        className={cn('flex', pictureClassName)}
        style={pictureStyle}
      >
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
  windowMarkerStatus = null,
  workspaceId,
  hostId,
  status,
  stopTip = null,
  isUnread,
  isPinned = false,
  pinnedColumn,
  isActive,
  dimmed = false,
  actionsDisabled = false,
  dragHandle = false,
  onOpen,
  onRename,
  beginRename = false,
  onBeginRenameConsumed,
  age,
  line,
  lineEnd = null,
  mark,
  fold = null,
  hoverDetails,
  menuHeader = null,
  menuItems,
  menuFooter,
  selection
}: BotSidebarRowProps): React.JSX.Element {
  const t = useTranslate()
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
  const ownMark = status === 'working' && !isWindowMarker ? 'working' : null
  // Working shows once, in the time's place, where every working row shows it.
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
          data-bot-pinned-tile={pinnedColumn === undefined ? undefined : ''}
          data-worktree-card-active={isActive ? 'primary' : undefined}
          data-worktree-card-v2-active-paint={v2ActivePaint ? '' : undefined}
          data-worktree-card-selected={(isMultiSelected && !isActive) || undefined}
          data-bot-window-marker={windowMarkerKey ?? undefined}
          aria-selected={isMultiSelected || undefined}
          aria-expanded={fold?.open}
          data-project-group-header-drag-handle={dragHandle && !renaming ? '' : undefined}
          className={cn(
            pinnedColumn === undefined
              ? cn(
                  BOT_SIDEBAR_ROW_CLASS_NAME,
                  BOT_ROW_END_CLASS_NAME.card,
                  // Two lines' height, so a bot with no activity yet doesn't grow on its first.
                  'min-h-12'
                )
              : cn(
                  WORKTREE_CARD_SURFACE_CLASS_NAME,
                  'group/bot-row @container/bot-row row-start-1 ml-0 flex min-h-20 min-w-0 flex-col items-start gap-1 p-2',
                  pinnedColumn === 1 && 'col-start-1',
                  pinnedColumn === 2 && 'col-start-2',
                  !isActive && 'border-worktree-sidebar-border bg-worktree-sidebar-accent/25'
                ),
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
            pictureClassName={pinnedColumn === undefined ? undefined : 'mr-0'}
            pictureStyle={botAvatarBadgeCutout(badge)}
            mark={<BotAvatarStatusBadge {...badge} />}
            windowMarker={isWindowMarker}
          />
          {/* Opens on pointer rest like Activity's cards, so sweeping across rows doesn't flash them.
              The trigger runs to the row's end, so the card always opens past the sidebar's edge as a
              workspace row's does. */}
          <ActivityThreadHoverCardRoot
            open={hoverOpen && !renaming}
            enabled={!renaming}
            onOpenChange={setHoverOpen}
            closeDelay={120}
            trigger={
              <div
                className={cn(
                  'flex min-w-0 flex-1 self-stretch',
                  actionsDisabled &&
                    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring'
                )}
                // The name takes focus only while it can be renamed; otherwise the row still can.
                tabIndex={actionsDisabled ? 0 : undefined}
                onFocus={(event) => setKeyboardFocus(event.target.matches(':focus-visible'))}
                onBlur={() => setKeyboardFocus(false)}
              >
                <BotRowText
                  secondLine={pinnedColumn === undefined ? line : null}
                  secondLineEnd={pinnedColumn === undefined ? lineEnd : null}
                  {...(renaming
                    ? null
                    : {
                        beforeEnd: nameMark,
                        // The icon's box is 3px wider than its ink.
                        value:
                          pinnedColumn !== undefined ? null : windowBadge ? (
                            <span className="-mr-0.75 flex items-center gap-1.5">
                              {windowMarkerStatus ? (
                                <span
                                  role="img"
                                  aria-label={getWorktreeStatusLabel(windowMarkerStatus)}
                                >
                                  <BotRowMarkGlyph mark={windowMarkerStatus} />
                                </span>
                              ) : null}
                              {windowBadge}
                            </span>
                          ) : (
                            age
                          ),
                        mark: mark === undefined ? ownMark : mark,
                        fold
                      })}
                >
                  <WorktreeTitleInlineRename
                    displayName={name}
                    showUnreadEmphasis={isUnread}
                    dimReadTitle={!isWindowMarker}
                    className={cn(
                      'text-[13px]',
                      pinnedColumn !== undefined ? 'line-clamp-2 leading-4' : 'leading-5'
                    )}
                    wrapTitle={pinnedColumn !== undefined}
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
                  {isPinned ? (
                    <span
                      role="img"
                      aria-label={t('bots.row.pinned', 'Pinned')}
                      className={cn(
                        'flex shrink-0 items-center text-muted-foreground',
                        pinnedColumn !== undefined && 'absolute top-2 right-2'
                      )}
                    >
                      <Pin className="size-3" aria-hidden="true" />
                    </span>
                  ) : null}
                  {renaming ? null : (
                    <WorktreeCardNotificationsMutedBadge worktreeId={workspaceId} />
                  )}
                </BotRowText>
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
          isPinned={isPinned}
          actionsDisabled={actionsDisabled}
          onRename={() => setRenameRequested(true)}
          menuHeader={menuHeader}
          menuClassName={windowMarkerKey ? 'w-56' : 'w-52'}
          menuItems={menuItems}
          menuFooter={menuFooter}
        />
      )}
    </ContextMenu>
  )
}
