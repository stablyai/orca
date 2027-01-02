import { Fragment, useRef, useState } from 'react'
import { PaneMenuFocusContext, type PaneMenuFocus } from './PaneActionButton'
import { EllipsisVertical } from 'lucide-react'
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
import {
  DropdownMenu,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuContent
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { pinnedPaneHeaderButtons } from '#shared/workspace-layout/pane-header-buttons'

type VisibilityChange = EventProps<'pane_header_button_visibility_changed'>
export type PaneHeaderSurface = VisibilityChange['surface']
type PaneHeaderButtonId = VisibilityChange['button']

const PANE_HEADER_BUTTONS_ATTRIBUTE = 'data-pane-header-buttons'

/** Menus that capture a whole pane's right-clicks leave these to the buttons' own menu. */
export function isPaneHeaderButtonsTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${PANE_HEADER_BUTTONS_ATTRIBUTE}]`) !== null
}

function paneHeaderButtonShown(
  settings: GlobalSettings | null | undefined,
  button: PaneHeaderButtonId
): boolean {
  return button === 'open_in_terminal'
    ? settings?.nativeChatContinueInTerminalButton === true
    : pinnedPaneHeaderButtons(settings).includes(button)
}

async function togglePaneHeaderButton(
  button: PaneHeaderButtonId,
  surface: PaneHeaderSurface
): Promise<void> {
  const { settings } = useAppStore.getState()
  const shown = !paneHeaderButtonShown(settings, button)
  const others = pinnedPaneHeaderButtons(settings).filter((id) => id !== button)
  await appStoreActions.updateSettingsOrThrow(
    button === 'open_in_terminal'
      ? { nativeChatContinueInTerminalButton: shown }
      : { paneHeaderPinnedButtons: shown ? [...others, button] : others }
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

export type PaneHeaderAction = {
  id: PaneHeaderButtonId
  icon: React.ReactElement
  label: string
  render: (menu: boolean) => React.ReactNode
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

export function PaneHeaderButtons({
  surface,
  actions,
  className,
  children
}: {
  surface: PaneHeaderSurface
  actions: readonly PaneHeaderAction[]
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const focusAfterClose = useRef<PaneMenuFocus | null>(null)
  const restoreOnClose = (focus: PaneMenuFocus) => {
    focusAfterClose.current = focus
  }
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuOffset, setMenuOffset] = useState(4)
  const { markCancelled, focusProps } = useCancelledDialogFocus()
  const pinned = useAppStoreKey(
    'settings',
    useShallow((settings) =>
      actions.filter(({ id }) => paneHeaderButtonShown(settings, id)).map(({ id }) => id)
    )
  )
  const overflow = actions.filter(({ id }) => !pinned.includes(id))
  const more = t('auto.components.skills.SkillsPage.moreActions', 'More actions')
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
        disabled={actions.length === 0}
        onKeyDown={actions.length > 0 ? openHeaderMenuFromKeyboard : undefined}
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
          {...(actions.length > 0 ? { [PANE_HEADER_BUTTONS_ATTRIBUTE]: '' } : {})}
          data-pane-header-surface={surface}
          className={cn('pane-title-actions flex shrink-0 items-center self-stretch', className)}
        >
          <TooltipSuppressionContext value={menuOpen}>
            {overflow.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="pane-title"
                    size="icon-xs"
                    aria-label={more}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <EllipsisVertical className="size-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  onCloseAutoFocus={(event) => {
                    const focus = focusAfterClose.current
                    if (focus) {
                      focusAfterClose.current = null
                      event.preventDefault()
                      if (focus !== 'preserve') {
                        queueMicrotask(focus)
                      }
                    }
                  }}
                  aria-label={more}
                  onClick={(event) => event.stopPropagation()}
                >
                  <PaneMenuFocusContext value={restoreOnClose}>
                    {overflow.map((action, index) => (
                      <Fragment key={action.id}>
                        {index > 0 && action.id === 'chat_settings' && <DropdownMenuSeparator />}
                        {action.render(true)}
                      </Fragment>
                    ))}
                  </PaneMenuFocusContext>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {actions
              .filter(({ id }) => pinned.includes(id))
              .map((action) => (
                <Fragment key={action.id}>{action.render(false)}</Fragment>
              ))}
            {children}
          </TooltipSuppressionContext>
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
        {actions.map(({ id, icon, label }) => (
          <ContextMenuItem
            key={id}
            role="menuitemcheckbox"
            aria-checked={pinned.includes(id)}
            className="min-h-8 cursor-pointer"
            onSelect={(event) => {
              event.preventDefault()
              queuePaneHeaderButtonToggle(id, surface)
            }}
          >
            {icon}
            <span className="min-w-0 flex-1 wrap-anywhere">
              {id === 'split' ? t('components.paneHeader.split', 'Split') : label}
            </span>
            <SwitchIndicator checked={pinned.includes(id)} size="compact" className="ml-2" />
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}
