import React, { useId, useState } from 'react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { HoverCardContent } from '@/components/ui/hover-card'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { WORKTREE_CARD_SURFACE_CLASS_NAME } from '@/components/sidebar/workspace-card/surface/worktree-card-frame-geometry'
import { WINDOW_MARKER_ROW_SURFACE_CLASS_NAME } from '@/components/window-ownership/WindowMarkerBadge'
import { WorktreeCardNotificationsMutedBadge } from '@/components/sidebar/workspace-card/identity/WorktreeCardNotificationsMutedBadge'
import { WorktreeTitleInlineRename } from '@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { useOpenThroughExit } from '@/hooks/use-open-through-exit'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectDrawsWorktreeCardV2 } from '@/store/appearance/worktree-card-style'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping
} from '../../avatars/bot-avatar-status-badge'
import { BotBatchContextMenuContent } from '../ordering/BotBatchContextMenu'
import { BotSidebarRowMenuContent } from './BotRowContextMenu'
import { BOT_ROW_END_CLASS_NAME, BotRowText, type BotRowFold } from './BotRowText'
import { botRowBadgeStatus } from './bot-row-marks'
import { minimalBotRowEnd, useMinimalBotRows } from './BotMinimalRowParts'
import type { BotHostDown } from '@/lib/bot-host-views'
import type {
  BotSidebarRowSelection,
  BotSidebarSelectionEntry
} from '../ordering/use-bot-sidebar-selection'
import type { UsageLimitStopBadgeTip } from '../../core/BotUsageLimitMark'
import { BOT_NAME_MAX_LENGTH } from '../../../../../../shared/bot-types'

export type { BotSidebarRowSelection }

/** One row of the Bots section, a bot's or a group's: picture, name and time, then its newest line. */
type BotSidebarRowProps = {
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
  /** The picture's corner shows it: a wait first, then work, then the quiet states. */
  status: WorktreeStatus | null
  /** Its chat, worker or run stopped on a usage limit while the row is quiet: the corner's tooltip. */
  stopTip?: UsageLimitStopBadgeTip | null
  isUnread: boolean
  isActive: boolean
  dimmed?: boolean
  /** Why its host can't be reached, which a Minimal row has no line to say. */
  down?: BotHostDown
  /** Its newest turn failed or couldn't be confirmed, which only the second line says in Classic. */
  unresolved?: 'failed' | 'unconfirmed' | null
  /** What its turn says while its provider retries. */
  retrying?: string | null
  /** It is no longer shared with this account, and listed until removed. */
  ended?: boolean
  /** Whose it still is, or what it waits for, while nothing else of it shows. */
  belongsTo?: string | null
  /** How its move to another computer stands. */
  moving?: { text: string; stopped: boolean } | null
  /** Its host is disconnected: Rename and Mark Read/Unread are off, as the caller's items are. */
  actionsDisabled?: boolean
  /** The Bots section's reorder: this row is where a drag starts. */
  dragHandle?: boolean
  onOpen: (event: { detail: number; target: EventTarget; repeat?: boolean }) => void
  onRename: (name: string) => Promise<void>
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  /** How long ago its newest line happened. */
  age: React.ReactNode
  /** What waits on the owner, at the row's end. */
  needsYou?: React.ReactNode
  /** The second line, under the name. */
  line: React.ReactNode
  /** At the end of the second line, such as new suggestions. */
  lineEnd?: React.ReactNode
  /** What the workspaces folded under it do, which its corner shows too. */
  foldedStatus?: 'permission' | 'working' | null
  /** Set for a row that folds. */
  fold?: BotRowFold | null
  /** What the hover card shows, rendered only while it is open. */
  hoverDetails: (keyboardFocus: boolean) => React.ReactNode
  /** Optional top-of-menu items (e.g. window actions) rendered before Rename. */
  menuHeader?: React.ReactNode
  /** Rename and Mark Read/Unread lead the menu; these follow. */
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
  workspaceId,
  hostId,
  status,
  stopTip = null,
  isUnread,
  isActive,
  dimmed = false,
  down = null,
  unresolved = null,
  retrying = null,
  ended = false,
  belongsTo = null,
  moving = null,
  actionsDisabled = false,
  dragHandle = false,
  onOpen,
  onRename,
  beginRename = false,
  onBeginRenameConsumed,
  age,
  needsYou = null,
  line,
  lineEnd = null,
  foldedStatus = null,
  fold = null,
  hoverDetails,
  menuHeader = null,
  menuItems,
  menuFooter,
  selection
}: BotSidebarRowProps): React.JSX.Element {
  const [renameRequested, setRenameRequested] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [hoverOpen, setHoverOpen] = useState(false)
  const detailsMounted = useOpenThroughExit(hoverOpen && !renaming)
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
  const badgeStatus = botRowBadgeStatus({ status, foldedStatus })
  const statusId = useId()
  const minimal = useMinimalBotRows()
  const badge = {
    status: badgeStatus,
    sleeping: useBotAvatarBadgeSleeping(workspaceId, badgeStatus, hostId, windowMarkerKey),
    stopTip
  }
  // The icon's box is 3px wider than its ink.
  const windowMark = windowBadge ? <span className="-mr-0.75 flex">{windowBadge}</span> : null
  const end = minimal
    ? minimalBotRowEnd({
        marks: {
          status,
          foldedStatus,
          stopTip,
          down,
          unresolved,
          retrying,
          ended,
          belongsTo,
          moving
        },
        windowMark,
        isUnread,
        needsYou,
        age
      })
    : { value: windowMark ?? age, badge: needsYou, describedBy: statusId, unread: isUnread }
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
          aria-expanded={fold?.open}
          data-project-group-header-drag-handle={dragHandle && !renaming ? '' : undefined}
          className={cn(
            BOT_SIDEBAR_ROW_CLASS_NAME,
            BOT_ROW_END_CLASS_NAME.card,
            // Two lines' height, so a bot with no activity yet doesn't grow on its first.
            minimal ? 'h-7 py-0' : 'min-h-12',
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
            pictureStyle={minimal ? undefined : botAvatarBadgeCutout(badge)}
            mark={minimal ? null : <BotAvatarStatusBadge {...badge} labelId={statusId} />}
            windowMarker={isWindowMarker}
          />
          {/* Opens on pointer rest like Activity's cards, so sweeping across rows doesn't flash them.
              The trigger runs to the row's end, so the card always opens past the sidebar's edge as a
              workspace row's does. */}
          <ActivityThreadHoverCardRoot
            open={hoverOpen && !renaming}
            enabled={!renaming}
            onOpenChange={setHoverOpen}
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
                  secondLine={line}
                  secondLineEnd={lineEnd}
                  oneLine={minimal}
                  {...(renaming
                    ? null
                    : {
                        value: end.value,
                        badge: end.badge,
                        // Its picture alone says so; the fold control must too.
                        describedBy:
                          badgeStatus === 'working' && !stopTip ? end.describedBy : undefined,
                        fold
                      })}
                >
                  <WorktreeTitleInlineRename
                    displayName={name}
                    showUnreadEmphasis={end.unread}
                    dimReadTitle={!isWindowMarker}
                    className="text-[13px] leading-5"
                    editingClassName="flex-1"
                    editingPresentation="field"
                    inputClassName="h-5 focus-visible:ring-inset"
                    maxLength={BOT_NAME_MAX_LENGTH}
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
                      <WorktreeCardNotificationsMutedBadge worktreeId={workspaceId} />
                    </>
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
              motion="row"
              // Portal clicks still bubble to the row through React.
              onClick={(event) => event.stopPropagation()}
            >
              {detailsMounted ? hoverDetails(keyboardFocus) : null}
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
          menuHeader={menuHeader}
          menuClassName={windowMarkerKey ? 'w-56' : 'w-52'}
          menuItems={menuItems}
          menuFooter={menuFooter}
        />
      )}
    </ContextMenu>
  )
}
