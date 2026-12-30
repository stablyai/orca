import { Check } from 'lucide-react'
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
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'
import { hiddenPaneHeaderButtons } from '../../../../shared/workspace-layout/pane-header-buttons'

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

function togglePaneHeaderButton(button: PaneHeaderButtonId, surface: PaneHeaderSurface): void {
  const { settings } = useAppStore.getState()
  const shown = !paneHeaderButtonShown(settings, button)
  if (button === 'open_in_terminal') {
    void appStoreActions.updateSettings({ nativeChatContinueInTerminalButton: shown })
  } else {
    const others = hiddenPaneHeaderButtons(settings).filter((hidden) => hidden !== button)
    void appStoreActions.updateSettings({
      paneHeaderHiddenButtons: shown ? others : [...others, button]
    })
  }
  track('pane_header_button_visibility_changed', { button, shown, surface })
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
              togglePaneHeaderButton(button, surface)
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
          // The minimum width keeps a spot to right-click once every button is hidden.
          className={cn(
            'pane-title-actions flex min-w-6 shrink-0 items-center self-stretch',
            className
          )}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <PaneHeaderButtonRows surface={surface} available={available} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
