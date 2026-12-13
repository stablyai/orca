import type React from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { Loader2 } from 'lucide-react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import type { StatusBarController } from '../composition/use-status-bar-controller'
import { isUsageDialogTarget } from './ProviderDetailsMenu'
import { isUsageOptionsMenuTarget } from './UsageOptionsMenu'

type Side = 'top' | 'right' | 'bottom' | 'left'
type DropdownMenuContentProps = React.ComponentProps<typeof DropdownMenuContent>

// A failed menu chunk stays inside the menu's own boundary instead of reloading the window.
const StatusBarUsageMenuPanel = lazyWithPreload(
  () =>
    import('./StatusBarUsageMenuPanel').then((module) => ({
      default: module.StatusBarUsageMenuPanel
    })),
  { reloadKey: 'status-bar-usage-menu', canRecover: () => false }
)

export const preloadUsageRosterMenuPanel = StatusBarUsageMenuPanel.preload

/** The Usage popover's body: every provider's row and drill-in, for the status bar and the rail rings alike. */
export function UsageRosterMenuContent({
  controller,
  side,
  align,
  collisionPadding,
  header,
  onNavigate,
  onPointerDown,
  onKeyDown,
  onCloseAutoFocus
}: {
  controller: StatusBarController
  side: Side
  align: 'start' | 'center' | 'end'
  collisionPadding?: DropdownMenuContentProps['collisionPadding']
  /** Rendered above the roster, inside the menu. */
  header?: React.ReactNode
  /** Called after a row leaves for Settings, so a menu the controller does not own closes too. */
  onNavigate?: () => void
  onPointerDown?: DropdownMenuContentProps['onPointerDown']
  onKeyDown?: DropdownMenuContentProps['onKeyDown']
  onCloseAutoFocus?: DropdownMenuContentProps['onCloseAutoFocus']
}): React.JSX.Element {
  const { usageMenuFocusHandoff } = controller
  return (
    <DropdownMenuContent
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      side={side}
      align={align}
      sideOffset={8}
      collisionPadding={collisionPadding}
      variant="picker"
      className="w-[440px] max-w-[calc(100vw-1rem)]"
      onInteractOutside={(event) => {
        if (isUsageDialogTarget(event.target) || isUsageOptionsMenuTarget(event.target)) {
          event.preventDefault()
        }
      }}
      onPointerDownOutside={(event) => {
        if (isUsageDialogTarget(event.target) || isUsageOptionsMenuTarget(event.target)) {
          event.preventDefault()
          return
        }
        usageMenuFocusHandoff.onPointerDownOutside()
      }}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onCloseAutoFocus={onCloseAutoFocus ?? usageMenuFocusHandoff.onCloseAutoFocus}
    >
      {header}
      <RecoverableRenderErrorBoundary
        boundaryId="status-bar.usage-menu"
        surface="overlay"
        compact
      >
        <StatusBarUsageMenuPanel.WithFallback
          recoveryEnabled={false}
          fallback={
            <div className="flex h-9 items-center justify-center text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
            </div>
          }
          controller={controller}
          onNavigate={onNavigate}
        />
      </RecoverableRenderErrorBoundary>
    </DropdownMenuContent>
  )
}
