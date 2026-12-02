import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, Ref, RefObject } from 'react'
import { Clock, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { useAppStore } from '@/store'
import {
  openUsageLimitContinueSetting,
  turnOnUsageLimitAutoContinue,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'

/** A 24px icon tool whose tooltip and accessible name are the same words. */
export function UsageLimitToolButton({
  label,
  disabled,
  busy,
  pressed,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  busy?: boolean
  pressed?: boolean
  onClick: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="chat-tool"
          size="icon-xs"
          aria-label={label}
          // Why aria-disabled: a natively disabled button drops focus and can't show its tooltip.
          aria-disabled={disabled || undefined}
          aria-busy={busy || undefined}
          aria-pressed={pressed}
          onClick={disabled ? undefined : onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Where focus goes once a control that held it has left: the swapped-in controls, else More. */
export type UsageLimitPendingFocus = 'slot' | 'more' | null

/** Holds the swappable controls; asks for focus to move on when it leaves while it (or a menu it
 *  opened) had focus. */
export function UsageLimitFocusSlot({
  pendingFocus,
  children
}: {
  pendingFocus: RefObject<UsageLimitPendingFocus>
  children: ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // React focus events bubble through portals, so a focused account-menu item counts as inside.
  const ownsFocus = useRef(false)
  useLayoutEffect(() => {
    const element = ref.current
    return () => {
      if (ownsFocus.current || element?.contains(document.activeElement)) {
        pendingFocus.current = 'slot'
      }
    }
  }, [pendingFocus])
  return (
    <div
      ref={ref}
      className="flex shrink-0 items-center gap-0.5"
      onFocus={() => {
        ownsFocus.current = true
      }}
      onBlur={() => {
        ownsFocus.current = false
      }}
    >
      {children}
    </div>
  )
}

function focusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body
}

/** Focuses the first usable control in `slot`, else `fallback`, only if focus fell to nowhere. */
export function restoreUsageLimitFocus(
  slot: HTMLElement | null,
  fallback: HTMLElement | null
): void {
  const target =
    slot?.querySelector<HTMLElement>('button:not([disabled]):not([aria-disabled="true"])') ??
    fallback
  if (!target || !focusLost()) {
    return
  }
  target.focus()
  // Radix restores focus to a removed menu trigger after its own deferred work; re-apply only if
  // that left focus nowhere, never over focus the person has since moved.
  requestAnimationFrame(() => {
    if (focusLost() && target.isConnected) {
      target.focus()
    }
  })
}

export type UsageLimitMoreItem = {
  key: string
  label: string
  disabled?: boolean
  onSelect: () => void
}

export function UsageLimitMoreMenu({
  triggerRef,
  items,
  closing = false,
  portalOwnerId
}: {
  triggerRef: Ref<HTMLButtonElement>
  items: readonly UsageLimitMoreItem[]
  /** True while the card is leaving: closes any open menu and suppresses Radix return-focus. */
  closing?: boolean
  /** Stamps the portalled menu with its card instance id so multi-pane focus recovery stays scoped. */
  portalOwnerId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.usageLimitActions.more', 'More actions')
  const [menuOpen, setMenuOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const open = closing ? false : menuOpen
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={(next) => setMenuOpen(!closing && next)}>
      {/* The label would sit over the open menu it names. */}
      <Tooltip open={tooltipOpen && !open} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="chat-tool"
              size="icon-xs"
              aria-label={label}
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        data-usage-limit-portal={portalOwnerId ?? ''}
        // A pointer close leaves no keyboard ring on More; keyboard closes still return focus
        // unless the card itself is leaving (parent handles focus recovery).
        onCloseAutoFocus={(event) => {
          if (closing || !isKeyboardOrVirtualFocus()) {
            event.preventDefault()
          }
        }}
      >
        {items.map((item) => (
          <DropdownMenuItem key={item.key} disabled={item.disabled} onSelect={item.onSelect}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function UsageLimitAutoContinueTool({
  auto,
  autoTime,
  disabled = false
}: {
  auto: NativeChatUsageLimitAutoContinueState
  autoTime: string | null
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const settingOn = useAppStore(
    (state) => state.settings?.nativeChatAutoContinueAfterUsageLimit === true
  )
  if (auto.kind === 'scheduled') {
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.cancelAt',
          "Don't continue at {{time}}",
          { time: autoTime }
        )}
        pressed
        disabled={disabled || auto.cancelDisabled}
        onClick={auto.cancel}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  // Off with the setting off: the clock turns it on here, and the host schedules this chat. The
  // host also says off for a chat it can't continue while the setting is on; that opens Settings.
  if (auto.kind === 'off' && !settingOn) {
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.turnOnAutoContinue',
          'Auto-continue on reset'
        )}
        pressed={false}
        disabled={disabled}
        onClick={turnOnUsageLimitAutoContinue}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  // The person stopped it: the clock turns it back on for this same cut. "Auto-continue settings…"
  // stays one button to the right in the More menu, so this never jumps to Settings.
  if (auto.kind === 'cancelled') {
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.wontContinue',
          "Won't continue automatically"
        )}
        disabled={disabled || auto.resumeDisabled}
        onClick={auto.resume}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  // Orca gave up for this cut after the retry budget: say so, and never offer the setting here.
  if (auto.kind === 'failed') {
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.stoppedRetrying',
          'Orca stopped retrying this chat after repeated limits'
        )}
        disabled={disabled}
        onClick={openUsageLimitContinueSetting}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  return (
    <UsageLimitToolButton
      label={t(
        'components.native-chat.usageLimitActions.autoContinueSettings',
        'Auto-continue settings'
      )}
      disabled={disabled}
      onClick={openUsageLimitContinueSetting}
    >
      <Clock className="size-3.5" />
    </UsageLimitToolButton>
  )
}
