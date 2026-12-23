import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  terminalLinkClickBehaviorFor,
  type TerminalLinkClickBehavior
} from '@/components/terminal-pane/links/gestures/terminal-link-click-behavior'

/** Preserve direct link opens for profiles that disabled terminal popovers before click actions existed. */
export function nativeChatPlainLinkClickBehavior(
  settings:
    | Pick<GlobalSettings, 'terminalLinkClickBehavior' | 'terminalLinkActionPopoverEnabled'>
    | null
    | undefined
): TerminalLinkClickBehavior {
  if (settings?.terminalLinkClickBehavior === undefined) {
    return settings?.terminalLinkActionPopoverEnabled === false ? 'open' : 'actions'
  }
  return terminalLinkClickBehaviorFor(settings)
}

export function chatWebClickBehavior(
  settings: GlobalSettings | null | undefined
): TerminalLinkClickBehavior {
  if (settings?.openLinksInApp) {
    return settings.showChatWebLinkActions ? 'actions' : 'open'
  }
  return nativeChatPlainLinkClickBehavior(settings)
}
