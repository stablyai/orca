import { Check, Ellipsis } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { hiddenPaneHeaderButtons } from '#shared/workspace-layout/pane-header-buttons'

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

function paneHeaderButtonLabel(button: PaneHeaderButtonId, t: Translate): string {
  switch (button) {
    case 'hand_off':
      return t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand Off to Agent')
    case 'open_in_terminal':
      return t(
        'components.tab.bar.SortableTabContextMenu.openTerminalCopy',
        'Open a copy in terminal'
      )
    case 'resume_in_chat':
      return t(
        'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewNativeChat',
        'Resume in New Chat'
      )
    case 'split':
      return t('components.paneHeader.split', 'Split')
  }
}

function PaneHeaderButtonRows({
  surface,
  available
}: {
  surface: PaneHeaderSurface
  available: readonly PaneHeaderButtonId[]
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  return (
    <>
      <ContextMenuLabel>{t('components.paneHeader.buttons', 'Header buttons')}</ContextMenuLabel>
      {available.map((button) => {
        const shown = paneHeaderButtonShown(settings, button)
        return (
          <ContextMenuItem
            key={button}
            role="menuitemcheckbox"
            aria-checked={shown}
            onSelect={(event) => {
              event.preventDefault()
              queuePaneHeaderButtonToggle(button, surface)
            }}
          >
            <span className="min-w-0 flex-1 truncate">{paneHeaderButtonLabel(button, t)}</span>
            <Check
              className={cn('size-3.5 text-muted-foreground', !shown && 'invisible')}
              aria-hidden
            />
          </ContextMenuItem>
        )
      })}
    </>
  )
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
        onClick={(event) => {
          event.stopPropagation()
          const { left, bottom } = event.currentTarget.getBoundingClientRect()
          event.currentTarget.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: left,
              clientY: bottom
            })
          )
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
  className,
  children
}: {
  surface: PaneHeaderSurface
  available: readonly PaneHeaderButtonId[]
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  const allHidden = useAppStoreKey(
    'settings',
    (settings) =>
      available.length > 0 && !available.some((button) => paneHeaderButtonShown(settings, button))
  )
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        disabled={available.length === 0}
        onContextMenu={(event) => {
          // A button's open menu is portaled, but its right-clicks still bubble here through React.
          if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) {
            event.preventDefault()
          }
        }}
      >
        <div
          {...(available.length > 0 ? { [PANE_HEADER_BUTTONS_ATTRIBUTE]: '' } : {})}
          className={cn('pane-title-actions flex shrink-0 items-center self-stretch', className)}
        >
          {allHidden ? <PaneHeaderMenuOpener /> : null}
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <PaneHeaderButtonRows surface={surface} available={available} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
