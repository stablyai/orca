import { useContext } from 'react'
import { cn } from '@/lib/class-names'
import { NativeChatInSubagentSheet } from '../subagents/native-chat-subagent-sheet-context'

/** Dark: lifted off the near-black pane, from host-owned tokens so plugin themes cannot hide consent. */
export const APPROVAL_CARD_DARK_SURFACE =
  'dark:border-foreground/10 dark:bg-[color-mix(in_srgb,var(--foreground)_7.5%,var(--card))]'

/** The worker dock around its joined cards, which sits outside their SecuritySurface: the same
 *  surface from the host tokens by name, its edge drawn inside so the rows keep their place. */
export const APPROVAL_DOCK_DARK_FRAME =
  'dark:rounded-xl dark:bg-[color-mix(in_srgb,var(--orca-security-foreground)_7.5%,var(--orca-security-card))] dark:outline dark:-outline-offset-1 dark:outline-[color-mix(in_srgb,var(--orca-security-foreground)_10%,transparent)]'

// Matches the message box's gap; tray rows or a message box below the card add their own.
const APPROVAL_SLOT_BOTTOM_GAP =
  'pb-4 [[data-native-chat-dock]:has([data-composer-tray-row],>[data-native-chat-composer-scope])_&]:pb-1'

/** The approval card's wrapper classes for where it sits: the chat's own slot, a stacked card,
 *  joined inside the worker dock, which draws the frame and scrolls, or a subagent sheet's prompt
 *  slot, whose own gutter already matches its rows. */
export function approvalCardFrameClasses({
  stacked,
  joined,
  quiet,
  roomy = false,
  inSheet = false
}: {
  stacked: boolean
  joined: boolean
  quiet: boolean
  /** Takes a reply in the chat's own slot, with room to space its parts out. */
  roomy?: boolean
  inSheet?: boolean
}): { outer: string; gutter: string; column: string; card: string } {
  const fill = !stacked && 'h-full min-h-0 max-h-full'
  const surface = cn(
    'rounded-xl border border-border bg-card shadow-sm',
    APPROVAL_CARD_DARK_SURFACE
  )
  return {
    outer: joined
      ? ''
      : stacked
        ? 'bg-chat-pane'
        : cn(
            'min-h-0 overflow-hidden bg-chat-pane',
            // Where the slot around it scrolls, the card keeps its height so its answers stay reachable.
            inSheet
              ? 'shrink-0'
              : 'shrink [[data-native-chat-dock-fit~=dock]_[data-native-chat-dock]_&]:shrink-0'
          ),
    gutter: cn(
      'flex w-full',
      joined
        ? null
        : inSheet
          ? 'mx-auto max-w-(--chat-content-max-width) px-[5px] pt-2'
          : // Quiet: the composer's lane, so the card's border meets the message box's at every width.
            quiet
            ? 'px-3 pt-2 sm:px-4'
            : 'mx-auto max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4',
      !joined && !inSheet && (stacked ? 'pb-1' : APPROVAL_SLOT_BOTTOM_GAP),
      fill
    ),
    column: cn(
      'flex w-full',
      quiet && !joined && !inSheet && 'mx-auto max-w-(--chat-content-max-width)',
      fill
    ),
    card: cn(
      'flex min-h-0 w-full flex-1 flex-col overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      roomy
        ? cn(surface, 'gap-3.5 p-4')
        : joined
          ? 'gap-2.5 px-4 py-3 focus-visible:ring-inset'
          : quiet
            ? cn(surface, 'gap-2.5 p-3')
            : cn(surface, 'gap-2.5 px-4 py-3')
    )
  }
}

/** The approval card's frame where it renders, inside a subagent sheet or not. */
export function useApprovalCardFrameClasses(
  place: Omit<Parameters<typeof approvalCardFrameClasses>[0], 'inSheet'>
): ReturnType<typeof approvalCardFrameClasses> {
  return approvalCardFrameClasses({ ...place, inSheet: useContext(NativeChatInSubagentSheet) })
}
