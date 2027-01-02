import { useState } from 'react'
import { Ellipsis, MessageSquarePlus, MessagesSquare, SquareTerminal } from 'lucide-react'
import { useCancelledDialogFocus } from '@/components/dismiss/use-cancelled-dialog-focus'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { SwitchIndicator } from '@/components/ui/switch'
import { TooltipSuppressionContext } from '@/components/ui/tooltip'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { hiddenPaneHeaderButtons } from '#shared/workspace-layout/pane-header-buttons'
import { PaneSplitIcon, type PaneSplitSide } from './PaneActionButton'

type VisibilityChange = EventProps<'pane_header_button_visibility_changed'>
export type PaneHeaderSurface = VisibilityChange['surface']
export type PaneHeaderButtonId = VisibilityChange['button']

const PANE_HEADER_BUTTONS_ATTRIBUTE = 'data-pane-header-buttons'

/** Menus that capture a whole pane's right-clicks leave these to the buttons' own menu. */
export function isPaneHeaderButtonsTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${PANE_HEADER_BUTTONS_ATTRIBUTE}]`) !== null
}

export function paneHeaderButtonShown(
  settings: GlobalSettings | null | undefined,
  button: PaneHeaderButtonId
): boolean {
  return button === 'open_in_terminal'
    ? settings?.nativeChatContinueInTerminalButton !== false
    : !hiddenPaneHeaderButtons(settings).includes(button)
}

async function togglePaneHeaderButton(
  button: PaneHeaderButtonId,
  surface: PaneHeaderSurface
): Promise<void> {
  const { settings } = useAppStore.getState()
  const shown = !paneHeaderButtonShown(settings, button)
  const others = hiddenPaneHeaderButtons(settings).filter((hidden) => hidden !== button)
  await appStoreActions.updateSettingsOrThrow(
    button === 'open_in_terminal'
      ? { nativeChatContinueInTerminalButton: shown }
      : { paneHeaderHiddenButtons: shown ? others : [...others, button] }
  )
  track('pane_header_button_visibility_changed', { button, shown, surface })
}

let lastToggle: Promise<void> = Promise.resolve()

/** The store updates only once a save lands, so each toggle waits for the one before it. */
function queuePaneHeaderButtonToggle(button: PaneHeaderButtonId, surface: PaneHeaderSurface): void {
  lastToggle = lastToggle
    .then(() => togglePaneHeaderButton(button, surface))
    .catch((error: unknown) => console.error('Failed to save the header buttons:', error))
}

function headerButton(button: PaneHeaderButtonId, side: PaneSplitSide, t: Translate) {
  switch (button) {
    case 'hand_off':
      return {
        icon: <MessageSquarePlus />,
        label: t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand Off to Agent')
      }
    case 'open_in_terminal':
      return {
        icon: <SquareTerminal />,
        label: t(
          'components.tab.bar.SortableTabContextMenu.openTerminalCopy',
          'Open a copy in terminal'
        )
      }
    case 'resume_in_chat':
      return {
        icon: <MessagesSquare />,
        label: t(
          'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewNativeChat',
          'Resume in New Chat'
        )
      }
    case 'split':
      return {
        icon: <PaneSplitIcon side={side} />,
        label: t('components.paneHeader.split', 'Split')
      }
  }
}

function PaneHeaderButtonRow({
  surface,
  button,
  splitSide
}: {
  surface: PaneHeaderSurface
  button: PaneHeaderButtonId
  splitSide: PaneSplitSide
}): React.JSX.Element {
  const t = useTranslate()
  const shown = useAppStoreKey('settings', (settings) => paneHeaderButtonShown(settings, button))
  const { icon, label } = headerButton(button, splitSide, t)
  return (
    <ContextMenuItem
      role="menuitemcheckbox"
      aria-checked={shown}
      className="min-h-8 cursor-pointer"
      onSelect={(event) => {
        event.preventDefault()
        queuePaneHeaderButtonToggle(button, surface)
      }}
    >
      {icon}
      <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
      <SwitchIndicator checked={shown} size="compact" className="ml-2" />
    </ContextMenuItem>
  )
}

function openHeaderMenu(button: HTMLButtonElement): void {
  const { left, bottom } = button.getBoundingClientRect()
  button.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: left,
      clientY: bottom
    })
  )
}

function openHeaderMenuFromKeyboard(event: React.KeyboardEvent): void {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) {
    return
  }
  if (!(event.target instanceof HTMLButtonElement && event.currentTarget.contains(event.target))) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) {
    openHeaderMenu(event.target)
  }
}

/** Unseen until hovered or focused, so the menu stays reachable once every button is hidden. */
function PaneHeaderMenuOpener(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex opacity-0 focus-within:opacity-100 hover:opacity-100">
      <Button
        type="button"
        variant="pane-title"
        size="icon-xs"
        aria-label={t('components.paneHeader.buttons', 'Header buttons')}
        aria-haspopup="menu"
        {...keepFocusPressProps}
        onClick={(event) => {
          event.stopPropagation()
          openHeaderMenu(event.currentTarget)
        }}
      >
        <Ellipsis className="size-3" />
      </Button>
    </span>
  )
}

/** A pane header's button row. Right-clicking it picks which of the `available` buttons show. */
export function PaneHeaderButtons({
  surface,
  available,
  splitSide,
  className,
  children
}: {
  surface: PaneHeaderSurface
  available: readonly PaneHeaderButtonId[]
  splitSide: PaneSplitSide
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuOffset, setMenuOffset] = useState(4)
  const { markCancelled, focusProps } = useCancelledDialogFocus()
  const allHidden = useAppStoreKey(
    'settings',
    (settings) =>
      available.length > 0 && !available.some((button) => paneHeaderButtonShown(settings, button))
  )
  return (
    <ContextMenu
      onOpenChange={(open) => {
        setMenuOpen(open)
        if (open) {
          focusProps.onOpenAutoFocus()
        }
      }}
    >
      <ContextMenuTrigger
        asChild
        disabled={available.length === 0}
        onKeyDown={available.length > 0 ? openHeaderMenuFromKeyboard : undefined}
        onMouseDownCapture={(event) => {
          // Right-click should leave the caret in the pane for Escape.
          if (event.button === 2) {
            event.preventDefault()
          }
        }}
        onContextMenu={(event) => {
          // A button's open menu is portaled, but its right-clicks still bubble here through React.
          if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) {
            event.preventDefault()
            return
          }
          // Keep the whole header visible as the user toggles buttons.
          const { bottom } = event.currentTarget.getBoundingClientRect()
          setMenuOffset(Math.max(0, bottom - event.clientY) + 4)
        }}
      >
        <div
          {...(available.length > 0 ? { [PANE_HEADER_BUTTONS_ATTRIBUTE]: '' } : {})}
          className={cn('pane-title-actions flex shrink-0 items-center self-stretch', className)}
        >
          {allHidden ? <PaneHeaderMenuOpener /> : null}
          {/* A delayed tooltip over the menu would take the first Escape. */}
          <TooltipSuppressionContext value={menuOpen}>{children}</TooltipSuppressionContext>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        aria-label={t('components.paneHeader.buttons', 'Header buttons')}
        alignOffset={menuOffset}
        sticky="always"
        onEscapeKeyDown={markCancelled}
        onCloseAutoFocus={focusProps.onCloseAutoFocus}
        className="max-w-xs"
      >
        {available.map((button) => (
          <PaneHeaderButtonRow
            key={button}
            button={button}
            surface={surface}
            splitSide={splitSide}
          />
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}
