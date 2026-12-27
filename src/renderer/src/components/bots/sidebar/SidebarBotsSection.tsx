import type { BotWindowClaim } from '../../../../../shared/window-ownership/window-claims'
import { BotSidebarEntry } from './rows/BotSidebarEntry'
import { SidebarBotsSectionContent } from './SidebarBotsSectionContent'

export type SidebarBotsSectionProps = {
  onOpenBot: () => void
  reorderable?: boolean
  standalone?: boolean
  /** True inside a popped-out bot or bot-tab window: scopes rows, search, options, and + to this window. */
  windowScoped?: boolean
  /** True when this window also renders a Projects section below or above Bots. */
  mixedSidebar?: boolean
  /** Overrides whether the Bots section header sits flush against the window toolbar. */
  flushTop?: boolean
  /** True inside a popped-out bot chat tab window: omits the Bots section header and ignores inherited filters. */
  tabScoped?: boolean
  /** Explicit bot claims for a bot-tab window whose primary window claim is a group claim. */
  scopedClaims?: readonly BotWindowClaim[]
}

// Bot windows need their visible rows and shortcut targets in the same commit.
export function SidebarBotsSection(props: SidebarBotsSectionProps): React.JSX.Element {
  return <SidebarBotsSectionContent {...props} Entry={BotSidebarEntry} />
}
