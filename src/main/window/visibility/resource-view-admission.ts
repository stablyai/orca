import type { BrowserWindow } from 'electron'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import type { ResourceViewAdmission } from '../../../shared/diagnostics/resource-view-admission'

export function isResourceWindowVisible(window: BrowserWindow | null): boolean {
  return !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized()
}

export function assertResourceViewVisible(
  event: { readonly sender: { readonly id: number } },
  admission?: ResourceViewAdmission
): void {
  if (
    admission?.resourceManagerView &&
    !getRuntimeDesktopSurface().isResourceViewVisible?.(event.sender.id)
  ) {
    throw new Error('view_not_visible')
  }
}
