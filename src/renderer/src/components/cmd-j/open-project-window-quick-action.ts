import { SquareArrowOutUpRight } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import {
  claimWindowItem,
  getWindowMoveDestinations
} from '@/lib/workspace/ownership/window-ownership-client'
import type { CmdJQuickAction } from './quick-actions'
import type { CmdJQuickActionAvailability, CmdJQuickActionContext } from './quick-action-context'

export const OPEN_PROJECT_IN_NEW_WINDOW_ACTION_ID = 'open-project-in-new-window'

function availability(ctx: CmdJQuickActionContext): CmdJQuickActionAvailability {
  if (!ctx.activeProjectClaim) {
    return { available: false, reason: 'no-active-workspace' }
  }
  if (ctx.runtimeMode !== 'local-desktop') {
    return { available: false, reason: 'client-action-unsupported' }
  }
  return { available: true }
}

/** The palette mirror of the sidebar's "Open Project in New Window", where there is no project menu. */
export function getOpenProjectInNewWindowQuickAction(): CmdJQuickAction {
  return {
    id: OPEN_PROJECT_IN_NEW_WINDOW_ACTION_ID,
    kind: 'action',
    title: translate('sidebar.windowMenu.openProjectInNewWindow', 'Open Project in New Window'),
    description: '',
    icon: SquareArrowOutUpRight,
    verbKeywords: ['new window', 'separate window', 'project window', 'side by side'],
    isAvailable: availability,
    run: async (ctx) => {
      const ready = availability(ctx)
      if (!ready.available) {
        return { status: 'unavailable', reason: ready.reason }
      }
      if (!ctx.activeProjectClaim) {
        return { status: 'unavailable', reason: 'no-active-workspace' }
      }
      const destinations = getWindowMoveDestinations(ctx.activeProjectClaim)
      if (!destinations || !destinations.canOpenInNewWindow) {
        return { status: 'unavailable', reason: 'project-window-unavailable' }
      }
      const result = await claimWindowItem(ctx.activeProjectClaim, 'new-window')
      if (!result.ok) {
        throw new Error(
          translate(
            'sidebar.windowMenu.projectOpenFailed',
            'Could not open project in a new window.'
          )
        )
      }
      return { status: 'ok' }
    }
  }
}
